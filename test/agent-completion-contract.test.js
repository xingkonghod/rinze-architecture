'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// Execute the real agent with fake model/filesystem; no sockets, private config or runtime writes.
async function finish(verdict, evidence = true) {
  const events = []
  let saved
  const fakeFs = { existsSync: () => true, mkdirSync() {}, writeFileSync(file, text) { saved = JSON.parse(text) } }
  const model = { chat: async ({ schema }) => {
    if (schema) {
      if (verdict instanceof Error) throw verdict
      return { content: verdict }
    }
    return { content: '已经完成。' }
  } }
  const dependencies = {
    'node:fs': fakeFs, './shellallow': {}, './skills-candidate': { propose: async () => null },
    './llm': model, './critic': {}, './audit': {},
    './lib': { ROOT: '/fixture', SHARED: '/fixture/shared' },
    './config': { load: () => ({ model: 'fake', accessMode: 'full' }) },
    './tools/index': { ALL_TOOLS: [] },
  }
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../agent.js'), 'utf8'), {
    module, exports: module.exports, require: name => Object.hasOwn(dependencies, name) ? dependencies[name] : require(name),
    process: { env: { RINZE_AGENT_PROVIDER: 'local' } }, console,
  }, { filename: 'agent.js' })
  const state = new module.exports.TaskState('fixture', '创建指定文件', '/fixture', ['/fixture'])
  state.toolLogs = evidence ? [{ name: 'write_file', out: 'permission denied' }] : []
  const result = await module.exports.runTask({ resumeOf: state, onEvent: e => events.push(e) })
  return { result, events, saved }
}

test('completion: negative judge cannot become a successful task', async () => {
  const { result, events, saved } = await finish('{"done":false,"missing":"文件没有写入"}')
  assert.equal(result.ok, false)
  assert.match(result.text, /文件没有写入/)
  assert.equal(saved.completed, false)
  assert.equal(events.find(e => e.type === 'done')?.ok, false)
})
test('completion: positive judge preserves verified success', async () => {
  const { result, saved } = await finish('{"done":true,"missing":""}')
  assert.equal(result.ok, true)
  assert.equal(saved.completed, true)
})
for (const [name, verdict] of [
  ['string false', '{"done":"false","missing":""}'],
  ['missing done', '{"missing":""}'],
  ['invalid JSON', 'not json'],
  ['judge unavailable', new Error('offline')],
]) test('completion: ' + name + ' cannot verify success', async () => {
  const { result } = await finish(verdict)
  assert.equal(result.ok, false)
  assert.match(result.text, /未能确认/)
})
test('completion: no tool evidence does not claim execution succeeded', async () => {
  const { result } = await finish('', false)
  assert.equal(result.ok, false)
  assert.match(result.text, /未能确认/)
})
