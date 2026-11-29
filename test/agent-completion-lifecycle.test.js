'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const source = fs.readFileSync(path.join(__dirname, '../agent.js'), 'utf8')
const toolSource = fs.readFileSync(path.join(__dirname, '../tools/agent.js'), 'utf8')

// Only source reads above touch disk. Agent dependencies fail closed; no real config,
// filesystem, model, critic, shell or other tool implementation is loaded by the VM.
function fixture({ model, cli = false, env = {}, gate } = {}) {
  const saved = [], events = [], output = [], exits = []
  const fakeFs = {
    existsSync: () => true, mkdirSync() {},
    writeFileSync(file, text) { saved.push(JSON.parse(text)) },
    readFileSync() { return JSON.stringify(saved.at(-1)) },
  }
  const deps = {
    'node:fs': fakeFs, 'node:path': path,
    'node:os': { homedir: () => '/fixture' },
    'node:crypto': { randomUUID: () => 'fixture-id' },
    './shellallow': {}, './skills-candidate': { propose: async () => null },
    './llm': { chat: model || (async () => ({ content: 'claimed done' })) },
    './critic': { beforeTool: gate || (async () => ({ allow: true })) },
    './audit': { record() {} },
    './lib': { ROOT: '/fixture', SHARED: '/fixture/shared' },
    './config': { load: () => ({ model: 'fake', accessMode: 'full' }) },
    './tools/index': { ALL_TOOLS: [], runTool: async () => 'fixture evidence' },
  }
  const mod = { exports: {} }
  const load = name => {
    if (!Object.hasOwn(deps, name)) throw new Error('Unexpected dependency: ' + name)
    return deps[name]
  }
  load.main = cli ? mod : null
  vm.runInNewContext(source, {
    module: mod, exports: mod.exports, require: load,
    process: { env: { RINZE_AGENT_PROVIDER: 'local', ...env }, argv: ['node', 'agent.js', 'fixture'], exit: code => exits.push(code) },
    console: { log: (...args) => output.push(args.join(' ')) },
  }, { filename: 'agent.js' })
  const state = new mod.exports.TaskState('fixture', 'fixture task', '/fixture', ['/fixture'])
  return { ...mod.exports, state, saved, events, output, exits,
    run: opts => mod.exports.runTask({ resumeOf: state, onEvent: e => events.push(e), ...opts }) }
}
function stale(state) {
  Object.assign(state, { done: true, completed: true, verification: 'verified', result: 'old success', reason: 'completed' })
}
function stopped(f, result, reason) {
  const saved = f.saved.at(-1)
  const event = f.events.findLast(e => e.type === 'done')
  for (const value of [saved, result, event]) {
    assert.ok(value, 'terminal state, return and done event must all exist')
    assert.equal(value.done, true)
    assert.equal(value.completed, false)
    assert.equal(value.verification, 'unverified')
    assert.equal(value.reason, reason)
  }
  assert.equal(result.ok, false)
  assert.equal(event.ok, result.ok)
  assert.equal(event.steps, result.steps)
  assert.equal(event.cost, result.cost)
  assert.equal(saved.result, result.text)
  assert.notEqual(saved.result, 'old success')
}

test('completion lifecycle: fresh states explicitly start unverified', () => {
  const { state } = fixture()
  assert.equal(state.done, false)
  assert.equal(state.completed, false)
  assert.equal(state.verification, 'unverified')
  assert.equal(state.reason, null)
})
test('completion lifecycle: resume clears and persists prior success before model call', async () => {
  let f
  f = fixture({ model: async () => {
    const running = f.saved.at(-1)
    assert.equal(running.done, false)
    assert.equal(running.completed, false)
    assert.equal(running.verification, 'unverified')
    assert.equal(running.result, null)
    assert.equal(running.reason, null)
    return { content: 'new claim' }
  } })
  stale(f.state)
  const result = await f.run()
  stopped(f, result, 'unverified')
})
for (const resumeById of [false, true]) {
  for (const reason of ['budget', 'step_limit', 'model_error', 'execution_error']) {
    test(`completion lifecycle: ${reason} clears stale success (resume by ${resumeById ? 'id' : 'object'})`, async () => {
      const f = fixture({
        model: async () => {
          if (reason === 'model_error') throw new Error('offline fixture')
          return { toolCalls: [{ id: 'call', name: 'read_file', arguments: {} }] }
        },
        gate: async () => { throw new Error('gate fixture') },
      })
      stale(f.state)
      const opts = {}
      if (reason === 'budget') { f.state.cost = 2; opts.budget = 1 }
      if (reason === 'step_limit') { f.state.steps = 3; opts.maxSteps = 3 }
      if (resumeById) { f.state.save(); opts.resumeOf = 'fixture' }
      const result = await f.run(opts)
      stopped(f, result, reason)
    })
  }
}
test('completion lifecycle: terminal verified success agrees across state, return and event', async () => {
  const f = fixture({ model: async ({ schema }) => ({ content: schema ? '{"done":true,"missing":""}' : 'done' }) })
  f.state.toolLogs.push({ name: 'read_file', out: 'fixture' })
  const result = await f.run()
  for (const value of [f.saved.at(-1), result, f.events.findLast(e => e.type === 'done')]) {
    assert.equal(value.done, true)
    assert.equal(value.completed, true)
    assert.equal(value.verification, 'verified')
    assert.equal(value.reason, 'completed')
  }
  assert.equal(result.ok, true)
})
for (const [label, env] of [
  ['unverified', {}],
  ['budget', { RINZE_AGENT_BUDGET: '-1' }],
  ['step limit', { RINZE_AGENT_MAX_STEPS: '-1' }],
]) test(`completion lifecycle: CLI labels ${label} stop instead of completion`, async () => {
  const f = fixture({ cli: true, env })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.exits.at(-1), 1)
  assert.ok(f.output.some(line => line.includes('[未完成]')))
  assert.ok(f.output.every(line => !line.includes('[完成]')))
})
for (const verdict of ['{"done":true}', '{"done":true,"missing":null}', '{"done":true,"missing":false}']) {
  test('completion lifecycle: invalid missing field remains unverified: ' + verdict, async () => {
    const f = fixture({ model: async ({ schema }) => ({ content: schema ? verdict : 'done' }) })
    f.state.toolLogs.push({ name: 'read_file', out: 'fixture' })
    stopped(f, await f.run(), 'unverified')
  })
}
test('completion lifecycle: negative judge agrees across state, return and event', async () => {
  const f = fixture({ model: async ({ schema }) => ({ content: schema ? '{"done":false,"missing":"fixture missing"}' : 'done' }) })
  f.state.toolLogs.push({ name: 'read_file', out: 'fixture' })
  const result = await f.run()
  for (const value of [f.saved.at(-1), result, f.events.findLast(e => e.type === 'done')]) {
    assert.equal(value.done, true)
    assert.equal(value.completed, false)
    assert.equal(value.verification, 'incomplete')
    assert.equal(value.reason, 'incomplete')
  }
  assert.equal(result.ok, false)
})
test('completion lifecycle: continue clears old completion before its early save', async () => {
  const saves = []
  const state = { messages: [], done: true, completed: true, verification: 'verified', result: 'old success', reason: 'completed', save() { saves.push({ ...this }) } }
  const deps = {
    'node:fs': { readFileSync: () => '{"id":"fixture"}', writeFileSync() {} },
    'node:path': path, '../lib': { SHARED: '/fixture/shared', ROOT: '/fixture' },
    '../agent': { TaskState: { load: () => state }, runTask: async () => ({ id: 'fixture', ok: false, steps: 0, cost: 0, text: 'stopped' }) },
  }
  const mod = { exports: {} }
  vm.runInNewContext(toolSource, {
    module: mod, exports: mod.exports,
    require: name => { if (!Object.hasOwn(deps, name)) throw new Error('Unexpected dependency: ' + name); return deps[name] },
  }, { filename: 'tools/agent.js' })
  const out = await mod.exports.runAgentTool({ mode: 'continue', task: 'continue fixture' })
  assert.match(out, /没做完/)
  assert.equal(saves[0].done, false)
  assert.equal(saves[0].completed, false)
  assert.equal(saves[0].verification, 'unverified')
  assert.equal(saves[0].result, null)
  assert.equal(saves[0].reason, null)
})