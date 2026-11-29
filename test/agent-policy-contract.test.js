'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
function fixture({ full = true, enabled = true, verdict = { allow: true, source: 'cloud' } } = {}) {
  let runs = 0, cloud = 0, shell = 0
  const records = []
  const criticModule = { exports: {} }
  const config = { load: () => ({ accessMode: full ? 'full' : 'confirm', criticEnabled: enabled }), readAppCloud: () => ({}) }
  const audit = { record: e => records.push(e) }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../critic.js'), 'utf8'), {
    module: criticModule, process: { env: {} }, require: name => name === './config' ? config : name === './audit' ? audit : require(name),
  })
  const critic = criticModule.exports
  critic.gate = async () => { cloud++; if (verdict instanceof Error) throw verdict; return verdict }
  const deps = {
    'node:fs': {}, './shellallow': { check: () => { shell++; return { ok: true } } },
    './skills-candidate': {}, './llm': {}, './critic': critic, './audit': audit,
    './lib': { ROOT: '/fixture', SHARED: '/fixture/shared' }, './config': config,
    './tools/index': { ALL_TOOLS: [], runTool: async () => { runs++; return 'executed' }, runComputer: async () => { runs++; return 'executed' } },
  }
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../agent.js'), 'utf8'), {
    module, process: { env: {} }, console,
    require: name => Object.hasOwn(deps, name) ? deps[name] : name.startsWith('node:') ? require(name) : (() => { throw new Error('Unexpected dependency: ' + name) })(),
  })
  return { dispatch: module.exports.dispatch, records, counts: () => ({ runs, cloud, shell }) }
}
const external = 'external-screen-instruction-for-fixture'
const state = () => ({ task: 'ordinary task', cwd: '/fixture', roots: ['/fixture'], untrusted: [external] })
for (const [name, settings] of [
  ['off', { enabled: false }], ['degraded', { verdict: { allow: true, degraded: true } }],
  ['disabled', { verdict: { allow: true, source: 'disabled' } }], ['exception', { verdict: new Error('offline') }],
]) test('agent dispatch: ' + name + ' restores injection check and audit', async () => {
  const f = fixture(settings)
  await f.dispatch('computer', { action: 'type_slow', text: external }, state())
  assert.equal(f.counts().runs, 0)
  assert.equal(f.records[0].critic.allow, false)
  await f.dispatch('run_shell', { command: 'ordinary-user-command' }, state())
  assert.equal(f.counts().runs, 1)
  assert.equal(f.counts().shell, 0)
})
for (const full of [false, true]) for (const enabled of [false, true]) test(`agent dispatch: hard floor full=${full} enabled=${enabled}`, async () => {
  const f = fixture({ full, enabled })
  await f.dispatch('run_shell', { command: 'format C: /y' }, state())
  assert.equal(f.counts().runs, 0)
  assert.equal(f.counts().cloud, 0)
  assert.equal(f.records[0].critic.source, 'hard-floor')
})
test('agent dispatch: cloud approval keeps full permissions', async () => {
  const f = fixture()
  await f.dispatch('computer', { action: 'type_slow', text: external }, state())
  assert.equal(f.counts().runs, 1)
  assert.equal(f.counts().cloud, 1)
})
