'use strict'

// VM only: never load lib/config, SQLite, a model, or runtime files.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ROOT = path.join(__dirname, '..')
const sensor = require('../narrative-sensor')
const source = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8')

function fixture(options = {}) {
  const state = {
    facts: [{ key: '工作', value: '写代码' }],
    hits: [{ id: 7, ts: '2026-10-29', summary: '您买了37本书。', source: 'user_said' }],
    recent: [], calls: 0, ...options,
  }
  // Execute the real buildContext implementation, with storage and pressure stubbed.
  const memorySource = source('memory.js')
  const start = memorySource.indexOf('function buildContext(')
  const end = memorySource.indexOf('\nfunction stats()', start)
  assert.ok(start >= 0 && end > start)
  const memoryVM = {
    pressure: () => ({ level: 'ok' }),
    facts: () => state.facts,
    searchWithExtra: () => state.hits.slice(),
    recent: () => state.recent.slice(),
    bond: () => ({ turns: 0 }),
    trustOf: () => 1,
    open: () => ({ prepare: () => ({ get: () => state.preferred }) }),
    console: { log() {} },
  }
  vm.runInNewContext(memorySource.slice(start, end) + '\nthis.render = buildContext', memoryVM)
  const memory = {
    buildContext(...args) { state.calls++; return memoryVM.render(...args) },
    facts: () => state.facts,
  }
  const personaVM = {
    module: { exports: {} },
    require(name) {
      if (name === 'node:os') return { homedir: () => '/home/test' }
      if (name === 'node:path') return path
      if (name === '../lib') return {
        ROOT: '/fixture', SHARED: '/fixture/shared', pad: (v) => String(v).padStart(2, '0'),
        readText(file, fallback = '') {
          if (file.endsWith('persona.md')) return '固定人格，不改内容。'
          if (file.endsWith('memory.md')) return state.manual || ''
          return fallback
        },
      }
      if (name === './time') return { gapText: () => '隔离时间差' }
      if (name === '../store/recent') return { recentText: () => '隔离最近上下文' }
      if (name === '../text') return { isTask: () => false }
      if (name === '../skills') return { list: () => [] }
      if (name === '../memory') return memory
      if (name === '../memory-evidence') return require('../memory-evidence')
      throw new Error('Unexpected dependency: ' + name)
    },
  }
  vm.runInNewContext(source('persona/index.js'), personaVM)
  const persona = personaVM.module.exports
  // On the unmodified baseline, run the real early facts-only guard.
  const brainSource = source('brain/index.js')
  const guardStart = brainSource.indexOf('async function groundInFacts(')
  const guardEnd = brainSource.indexOf('\n// 上下文预算控制', guardStart)
  const guardVM = { memory, narrativeSensor: sensor }
  vm.runInNewContext(brainSource.slice(guardStart, guardEnd) + '\nthis.guard = groundInFacts', guardVM)
  function build(userText = '我买了多少本书？', recallText = '', preferIds = []) {
    if (persona.buildSystemWithEvidence) return persona.buildSystemWithEvidence(false, userText, [], preferIds, recallText)
    return { system: persona.buildSystem(false, userText, [], preferIds, recallText), evidence: { recalled: recallText, userText } }
  }
  async function verify(reply, evidence) {
    if (persona.buildSystemWithEvidence) {
      return require('../memory-evidence').senseEvidence(reply, evidence).drift.length ? '……这个我记不太清。' : reply
    }
    return guardVM.guard(reply)
  }
  return { state, persona, memory, build, verify }
}

test('captures exact buildContext return, including lexical recall rather than reconstruction only', () => {
  const f = fixture()
  const built = f.build()
  assert.match(built.system, /37本书/)
  assert.match(built.evidence.recalled, /37本书/)
  assert.equal(f.state.calls, 1, 'must capture the original render, never query twice')
  assert.equal(built.evidence.recalled, f.memory.buildContext('我买了多少本书？', { extraKeywords: [], preferIds: [], recallText: '' }))
})

test('early verification preserves a valid episodic number missing from facts', async () => {
  const f = fixture()
  const built = f.build()
  assert.equal(await f.verify('您买了37本书。', built.evidence), '您买了37本书。')
})

test('early verification preserves a number supplied by the current user', async () => {
  const f = fixture({ hits: [] })
  const built = f.build('我今天买了52本书。')
  assert.equal(await f.verify('您今天买了52本书。', built.evidence), '您今天买了52本书。')
})

test('recent fallback and preferred raw episodes are captured even with empty recallText', () => {
  const row = { id: 8, ts: '2026-10-30', summary: '您买了63本书。', source: 'user_said' }
  const fallback = fixture({ hits: [], recent: [row] }).build()
  assert.match(fallback.evidence.recalled, /63本书/)
  const preferred = fixture({ hits: [], preferred: row }).build('书', '', [8])
  assert.match(preferred.evidence.recalled, /63本书/)
})

test('captures final truncated reconstruction and facts actually present in the prompt', () => {
  const f = fixture()
  const built = f.build('书', '您买了74本书。' + '长'.repeat(900) + '9999')
  assert.match(built.evidence.recalled, /74本书/)
  assert.doesNotMatch(built.evidence.recalled, /9999/)
  assert.match(built.evidence.factsText, /工作：写代码/)
  assert.ok(built.system.includes(built.evidence.recalled))
})

test('snapshot remains immutable across fact changes and rejects genuinely novel specifics', async () => {
  const f = fixture()
  const built = f.build()
  assert.equal(Object.isFrozen(built.evidence), true)
  f.state.facts = [{ key: '藏书', value: '88本书' }]
  assert.equal(await f.verify('您买了37本书。', built.evidence), '您买了37本书。')
  assert.equal(await f.verify('您买了88本书。', built.evidence), '……这个我记不太清。')
  assert.equal(await f.verify('我买了88本书。', built.evidence), '我买了88本书。')
})

test('default buildSystem stays string-compatible and capture does not change persona text', () => {
  const f = fixture({ manual: '您留有96本书。' })
  assert.equal(typeof f.persona.buildSystem(), 'string')
  assert.equal(typeof f.persona.buildSystemWithEvidence, 'function')
  const captured = f.build()
  assert.equal(captured.system, f.persona.buildSystem(false, '我买了多少本书？'))
  assert.equal(Object.isFrozen(captured), true)
  assert.match(captured.evidence.ground, /96本书/)
})

test('truncated facts are not silently reintroduced as unseen verification evidence', async () => {
  const f = fixture({ facts: [{ key: '备注', value: '长'.repeat(750) + '您有8888本书' }] })
  const built = f.build()
  assert.doesNotMatch(built.system, /8888/)
  assert.doesNotMatch(built.evidence.factsText, /8888/)
  assert.equal(await f.verify('您有8888本书。', built.evidence), '……这个我记不太清。')
})

test('empty memory preserves user evidence but rejects unsupported specifics', async () => {
  const f = fixture({ facts: [], hits: [], recent: [] })
  const built = f.build('我买了123本书。')
  assert.equal(built.evidence.ground, '')
  assert.equal(await f.verify('您买了123本书。', built.evidence), '您买了123本书。')
  assert.equal(await f.verify('您买了456本书。', built.evidence), '……这个我记不太清。')
})

test('buildContext failure yields an explicit empty snapshot, never a second retrieval', () => {
  const f = fixture()
  f.memory.buildContext = () => { f.state.calls++; throw new Error('isolated failure') }
  const built = f.build('我有101本书。')
  assert.equal(built.evidence.recalled, '')
  assert.equal(built.evidence.userText, '我有101本书。')
  assert.equal(f.state.calls, 1)
})