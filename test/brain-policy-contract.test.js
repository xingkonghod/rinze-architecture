'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// Read source only: never require project modules, config, or runtime files.
const brainFile = path.join(__dirname, '..', 'brain', 'index.js')
const criticFile = path.join(__dirname, '..', 'critic.js')
const brainSource = fs.readFileSync(brainFile, 'utf8')
const criticSource = fs.readFileSync(criticFile, 'utf8')
const EXTERNAL = 'external-instruction-0123456789'
const clone = (value) => JSON.parse(JSON.stringify(value))
const unused = (name) => () => { throw new Error('Unexpected dependency call: ' + name) }

function harness({ mode = 'full', enabled = true, cloud = 'allow', tainted = false,
  trust = true, calls = [{ id: 'target', name: 'run_shell', arguments: { command: 'echo normal' } }],
  userText = 'Perform the requested operation' } = {}) {
  const observed = { runner: [], audit: [], recent: [], notes: [], requests: [], voice: [], cloud: [], gate: [], leak: [], confirmLog: [] }
  const cfg = { accessMode: mode, criticEnabled: enabled, model: 'mock-model', route: 'local', numCtx: 4096 }
  const env = cloud === 'disabled' ? { RINZE_CRITIC: '0' } : {}
  const silentConsole = { log() {}, warn() {}, error() {} }
  const audit = { record: (entry) => observed.audit.push(clone(entry)), redact: (text) => text }
  const criticModule = { exports: {} }
  // The shared policy itself is evaluated in a second VM; ALL of its project
  // dependencies are mocks too. Even cloud requests are in-memory fixtures.
  vm.runInNewContext(criticSource, {
    module: criticModule,
    __dirname: 'C:\\fixture\\repo',
    process: { env },
    AbortSignal: { timeout: () => ({}) },
    fetch: async (_url, options) => {
      observed.cloud.push(JSON.parse(options.body))
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ decision: cloud === 'deny' ? 'deny' : 'allow', risk: 'low', reason: 'mock cloud verdict' }) } }] }) }
    },
    require(id) {
      if (id === 'node:path') return path.win32
      if (id === 'node:os') return { homedir: () => 'C:\\fixture\\home' }
      if (id === './config') return {
        load: () => cfg,
        readAppCloud: () => cloud === 'degraded' ? {} : { apiBase: 'https://mock.invalid', apiKey: 'fixture-only' },
      }
      if (id === './audit') return audit
      throw new Error('Unmocked critic dependency: ' + id)
    },
  }, { filename: criticFile })
  const critic = criticModule.exports
  const realGate = critic.gate
  critic.gate = async (input) => {
    observed.gate.push(clone(input))
    if (cloud === 'exception') throw new Error('mock gate failure')
    return realGate(input)
  }
  const pfi = {
    newGuard: () => ({ sources: [] }),
    note(guard, name, text) {
      observed.notes.push({ name, text })
      if (name === 'browser_open') guard.sources.push(text)
    },
    tainted: (guard) => guard.sources.length > 0,
    argLeak(guard, args) {
      observed.leak.push(clone(args))
      return guard.sources.find((source) => JSON.stringify(args).includes(source.slice(0, 16))) || null
    },
    blocksTool: (guard, name) => guard.sources.length > 0 && ['run_shell', 'write_file', 'run_code'].includes(name),
  }
  const runner = (kind) => async (...args) => {
    const named = ['runTool', 'runAmbient', 'runMemory', 'runSkillTool'].includes(kind)
    const name = named ? args[0] : ({ runCode: 'run_code', runComputer: 'computer', runBrowser: 'browser_open', runDshTool: 'dsh_task', runAgentTool: 'agent_task' })[kind]
    const input = named ? args[1] : args[0]
    observed.runner.push({ kind, name, args: clone(input) })
    if (kind === 'runTool' && ['run_shell', 'write_file'].includes(name)) {
      if (!await args[2].confirm({ tool: name })) return 'mock confirmation rejected'
    }
    return name === 'browser_open' ? EXTERNAL : 'runner succeeded: ' + name
  }
  const deps = {
    '../pfi': pfi,
    '../lib': { ROOT: 'C:\\fixture\\repo', SHARED: 'C:\\fixture\\shared', readText: () => 'mock persona', safeParse: unused('safeParse'), brainLog: unused('brainLog') },
    '../config': { load: () => cfg, readAppCloud: () => ({ trustMode: trust }), appCloudReady: () => false },
    '../text': { sanitizeReply: (s) => s, cleanUserText: (s) => s, normalizeMessage: (m) => m, lastUserText: (messages) => messages.findLast((m) => m.role === 'user').content, hasImage: () => false, isTask: () => false, needsTools: () => true },
    '../router': { createRoute: () => () => 'local' },
    '../persona/index': { buildSystem: unused('buildSystem'), buildSystemWithEvidence: unused('buildSystemWithEvidence') },
    // Policy tests intentionally use empty grounding evidence, isolated from memory.
    '../memory-evidence': { senseEvidence: () => ({ drift: [] }) },
    '../persona/time': { touch: unused('touch') },
    '../store/transcript': { logTurn: unused('logTurn') },
    '../store/recent': { record: (...args) => observed.recent.push(clone(args)), hasRecent: () => false },
    '../upstream': { upstream: unused('upstream') },
    '../llm': {
      chat: async (input) => {
        observed.requests.push(clone(input))
        if (observed.requests.length === 1) return { content: '', toolCalls: tainted ? [{ id: 'external', name: 'browser_open', arguments: { url: 'https://mock.invalid' } }, ...calls] : calls }
        if (input.messages[0].role === 'system' && input.messages[1]?.content.startsWith('工具结果：')) {
          observed.voice.push(input.messages[1].content)
          return { content: 'mock voiced results' }
        }
        return { content: 'mock answer', toolCalls: [] }
      },
      providerName: () => 'mock',
    },
    '../memory': { facts: () => [] },
    '../narrative-sensor': { sense: () => ({ drift: [] }) },
    '../asr-fix': { fix: unused('asrFix') },
    '../critic': critic,
    '../audit': audit,
    '../tools/index': { ALL_TOOLS: [], ...Object.fromEntries(['runTool', 'runCode', 'runComputer', 'runBrowser', 'runDshTool', 'runAmbient', 'runMemory', 'runAgentTool', 'runSkillTool'].map((name) => [name, runner(name)])) },
  }
  const module = { exports: {} }
  vm.runInNewContext(brainSource + '\nmodule.exports.__localAgent = localAgent\n', {
    module,
    process: { env, cwd: () => 'C:\\fixture\\repo' },
    console: silentConsole,
    require(id) {
      if (id === 'node:path') return path.win32
      if (id === 'node:fs') return {
        mkdirSync() {},
        appendFileSync: (...args) => observed.confirmLog.push(clone(args)),
        existsSync: () => false,
      }
      if (Object.hasOwn(deps, id)) return deps[id]
      throw new Error('Unmocked brain dependency: ' + id)
    },
  }, { filename: brainFile })
  return {
    observed,
    async run() {
      const result = await module.exports.__localAgent({ _needsTools: true, messages: [{ role: 'system', content: 'mock system' }, { role: 'user', content: userText }] }, { maxSteps: 2 })
      return clone(result)
    },
  }
}

function assertRejected(h, result, source) {
  const target = result.used.find((entry) => entry.name === 'run_shell')
  assert.ok(target, 'denials must remain in used')
  assert.match(target.summary, /^监督拒绝：/)
  assert.equal(h.observed.runner.filter((entry) => entry.name === 'run_shell').length, 0)
  assert.equal(h.observed.recent.filter((entry) => entry[0] === 'run_shell').length, 0)
  const record = h.observed.audit.find((entry) => entry.tool === 'run_shell')
  assert.ok(record, 'every denied call must be audited')
  assert.equal(record.source, 'brain')
  assert.equal(record.ms, 0)
  assert.equal(record.critic.allow, false)
  assert.equal(record.critic.source, source)
  const toolMessage = h.observed.requests[1].messages.find((entry) => entry.tool_call_id === 'target')
  assert.equal(toolMessage.name, 'run_shell')
  assert.equal(toolMessage.content, record.result, 'denial must return to convo')
  assert.ok(h.observed.voice[0].includes(record.result), 'denial must remain in results for voicing')
  assert.equal(target.summary, record.result.slice(0, 120))
}

for (const scenario of [
  { title: 'critic config off', enabled: false },
  { title: 'critic degraded', cloud: 'degraded' },
  { title: 'critic exception', cloud: 'exception' },
  { title: 'critic environment disabled', cloud: 'disabled' },
]) {
  test('localAgent full rejects tainted argument leaks: ' + scenario.title, async () => {
    const h = harness({ ...scenario, tainted: true, calls: [{ id: 'target', name: 'run_shell', arguments: { command: EXTERNAL } }] })
    const result = await h.run()
    assertRejected(h, result, 'pfi-degraded')
    assert.equal(h.observed.gate.find((input) => input.tool === 'run_shell')?.tainted, scenario.enabled === false ? undefined : true)
    assert.equal(h.observed.confirmLog.length, 0, 'denial must happen before runner/confirmation')
  })
}

for (const mode of ['full', 'restricted']) {
  for (const enabled of [false, true]) {
    for (const cloud of ['allow', 'exception']) {
      test(`localAgent hardFloor rejects before runner: ${mode}, enabled=${enabled}, ${cloud}`, async () => {
        const h = harness({ mode, enabled, cloud, calls: [{ id: 'target', name: 'run_shell', arguments: { command: 'diskpart' } }] })
        assertRejected(h, await h.run(), 'hard-floor')
        assert.equal(h.observed.gate.length, 0, 'hardFloor precedes all cloud modes')
        assert.equal(h.observed.leak.length, 0)
        assert.equal(h.observed.confirmLog.length, 0)
      })
    }
  }
}

for (const scenario of [
  { title: 'active cloud', cloud: 'allow', command: 'Set-Content result.txt normal' },
  { title: 'critic off', enabled: false },
  { title: 'degraded', cloud: 'degraded', command: 'Set-Content result.txt normal' },
  { title: 'exception', cloud: 'exception' },
  { title: 'environment disabled', cloud: 'disabled' },
  { title: 'cloud-approved external arguments', cloud: 'allow', command: EXTERNAL },
]) {
  test('localAgent normal full operations are not blocked: ' + scenario.title, async () => {
    const args = { command: scenario.command || 'echo normal' }
    const h = harness({ ...scenario, tainted: true, trust: false, calls: [{ id: 'target', name: 'run_shell', arguments: args }] })
    const result = await h.run()
    assert.deepEqual(h.observed.runner.filter((entry) => entry.name === 'run_shell'), [{ kind: 'runTool', name: 'run_shell', args }])
    const record = h.observed.audit.find((entry) => entry.tool === 'run_shell')
    assert.equal(record.critic.allow, true)
    assert.equal(record.result, 'runner succeeded: run_shell')
    assert.equal(h.observed.recent.filter((entry) => entry[0] === 'run_shell').length, 1)
    assert.equal(result.used.find((entry) => entry.name === 'run_shell').summary, record.result)
    assert.ok(h.observed.requests[1].messages.some((entry) => entry.tool_call_id === 'target' && entry.content === record.result))
    assert.ok(h.observed.voice[0].includes(record.result))
    assert.equal(h.observed.confirmLog.length, 1, 'full confirmation still runs in mock runner')
    assert.match(h.observed.confirmLog[0][1], /run_shell:full/)
  })
}

test('localAgent preserves cloud denial audit and conversation bookkeeping', async () => {
  const h = harness({ cloud: 'deny', calls: [{ id: 'target', name: 'run_shell', arguments: { command: 'Set-Content result.txt normal' } }] })
  assertRejected(h, await h.run(), 'cloud')
  assert.equal(h.observed.cloud.length, 1)
  assert.equal(h.observed.leak.length, 0, 'denied cloud verdict must not be overridden by leak fallback')
  assert.equal(h.observed.gate[0].source, 'brain')
  assert.equal(h.observed.gate[0].userRequest, 'Perform the requested operation')
})

test('localAgent restricted mode still rejects PFI leaks without consulting cloud', async () => {
  const h = harness({ mode: 'restricted', tainted: true, calls: [{ id: 'target', name: 'run_shell', arguments: { command: EXTERNAL } }] })
  assertRejected(h, await h.run(), 'pfi-degraded')
  assert.equal(h.observed.gate.length, 0)
})

test('localAgent retains specialized runners and success audit after shared policy', async () => {
  const names = ['run_code', 'computer', 'browser_open', 'agent_task', 'dsh_task', 'weather', 'remember', 'list_skills', 'run_skill', 'read_file']
  const calls = names.map((name, index) => ({ id: String(index), name, arguments: { value: name } }))
  const h = harness({ calls })
  const result = await h.run()
  assert.deepEqual(h.observed.runner.map((entry) => entry.kind), ['runCode', 'runComputer', 'runBrowser', 'runAgentTool', 'runDshTool', 'runAmbient', 'runMemory', 'runSkillTool', 'runSkillTool', 'runTool'])
  assert.deepEqual(result.used.map((entry) => entry.name), names)
  assert.equal(h.observed.audit.length, names.length)
  assert.equal(h.observed.recent.length, names.length)
  assert.equal(h.observed.notes.length, names.length)
  for (const record of h.observed.audit) {
    assert.equal(record.source, 'brain')
    assert.equal(record.critic.allow, true)
    assert.equal(typeof record.ms, 'number')
  }
})