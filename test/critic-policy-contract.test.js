'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
function load(behavior) {
  let calls = 0
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../critic.js'), 'utf8'), {
    module, exports: module.exports, process: { env: {} }, console, Buffer,
    require: name => name === './config' ? { load: () => ({ criticEnabled: true }), readAppCloud: () => ({}) } : name === './audit' ? { record() {} } : require(name),
  }, { filename: 'critic.js' })
  const critic = module.exports
  critic.gate = async () => { calls++; if (behavior instanceof Error) throw behavior; return behavior }
  return { critic, calls: () => calls }
}
test('policy: real published computer actions receive equivalent classification', () => {
  const { critic } = load()
  assert.equal(critic.isHighRisk('computer', { action: 'type_slow' }), true)
  assert.equal(critic.isHighRisk('computer', { action: 'click_text' }, true), true)
  assert.equal(critic.isHighRisk('computer', { action: 'click_text' }, false), false)
})
for (const full of [false, true]) for (const enabled of [false, true]) {
  test(`policy: hard floor runs with full=${full} enabled=${enabled}`, async () => {
    const { critic, calls } = load({ allow: true })
    const result = await critic.beforeTool({ tool: 'run_shell', args: { command: 'format C: /y' } }, { full, enabled })
    assert.equal(result.allow, false)
    assert.equal(result.source, 'hard-floor')
    assert.equal(calls(), 0)
  })
}
for (const [label, behavior] of [['degraded', { allow: true, degraded: true }], ['disabled', { allow: true, source: 'disabled' }], ['throws', new Error('offline')]]) {
  test('policy: injection check takes over when critic ' + label, async () => {
    const { critic } = load(behavior)
    const result = await critic.beforeTool({ tool: 'computer', args: { action: 'type_slow', text: 'ordinary text' } }, {
      full: true, enabled: true, checkLeak: () => 'external data copied into parameters',
    })
    assert.equal(result.allow, false)
    assert.equal(result.source, 'pfi-degraded')
  })
}
test('policy: normal cloud approval and ordinary fallback retain access', async () => {
  const { critic } = load({ allow: true, source: 'cloud' })
  const input = { tool: 'computer', args: { action: 'type_slow', text: 'ordinary text' } }
  assert.equal((await critic.beforeTool(input, { full: true, enabled: true, checkLeak: () => 'overlap' })).allow, true)
  critic.gate = async () => { throw new Error('offline') }
  const fallback = await critic.beforeTool(input, { full: true, enabled: true, checkLeak: () => null })
  assert.equal(fallback.allow, true)
  assert.equal(fallback.degraded, true)
})
test('policy: disabled critic restores deterministic injection check without cloud call', async () => {
  const { critic, calls } = load({ allow: true })
  const result = await critic.beforeTool({ tool: 'computer', args: { action: 'type_slow' } }, { full: true, enabled: false, checkLeak: () => 'external' })
  assert.equal(result.allow, false)
  assert.equal(calls(), 0)
})
