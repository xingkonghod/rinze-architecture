'use strict'

// Execute real brain function bodies with in-memory dependencies only.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const sensor = require('../narrative-sensor')
const { createEvidenceSnapshot, senseEvidence } = require('../memory-evidence')
const source = fs.readFileSync(path.join(__dirname, '..', 'brain', 'index.js'), 'utf8')

function section(startText, endText) {
  const start = source.indexOf(startText)
  const end = source.indexOf(endText, start)
  assert.ok(start >= 0 && end > start, 'real brain function boundaries must exist')
  return source.slice(start, end)
}

function harness({ draft = '您买了37本书。', rewritten = null, personal = true } = {}) {
  const calls = { facts: 0, models: 0, evidence: [], rewriteGround: [] }
  const context = {
    console: { log() {}, warn() {} }, process: { env: {} },
    memory: { facts() { calls.facts++; throw new Error('verification must never read mutable facts') } },
    llm: { async chat() { calls.models++; return { content: draft, toolCalls: [] } } },
    senseEvidence(reply, evidence) { calls.evidence.push(evidence); return senseEvidence(reply, evidence) },
    pfi: { newGuard: () => ({}) }, fitConvo() {}, LOCAL_MODEL: 'fixture',
    lastUserText: (messages) => messages.filter((m) => m.role === 'user').at(-1)?.content || '',
    claimsDone: () => false, asksAboutUser: () => personal,
    async regenerateGrounded(_draft, _drift, ground) { calls.rewriteGround.push(ground); return rewritten },
  }
  vm.createContext(context)
  vm.runInContext(section('async function groundInFacts(', '\n// 上下文预算控制') +
    section('async function localAgent(', '\n// 把一段文字伪装成 SSE 流') +
    '\nthis.guard = groundInFacts; this.agent = localAgent', context)
  return { calls, guard: context.guard, agent: context.agent }
}

const snapshot = (recalled = '您买了37本书。', userText = '我买了多少本书？') =>
  createEvidenceSnapshot({ recalled, userText })

test('groundInFacts executes without any model call or fresh facts query', async () => {
  const h = harness()
  assert.equal(await h.guard('我在这里。', snapshot()), '我在这里。')
  assert.equal(h.calls.models, 0)
  assert.equal(h.calls.facts, 0)
})

test('groundInFacts preserves episodic37 and current-user52 through the real function', async () => {
  const h = harness()
  assert.equal(await h.guard('您买了37本书。', snapshot()), '您买了37本书。')
  assert.equal(await h.guard('您今天买了52本书。', snapshot('', '我今天买了52本书。')), '您今天买了52本书。')
  assert.equal(h.calls.models, 0)
  assert.equal(h.calls.facts, 0)
})

test('groundInFacts rejects unsupported specifics even with an empty memory snapshot', async () => {
  const h = harness()
  assert.equal(await h.guard('您买了88本书。', snapshot('', '你好')), '……这个我记不太清。')
  assert.equal(await h.guard('您买了88本书。', snapshot()), '……这个我记不太清。')
  assert.equal(h.calls.facts, 0)
})

test('groundInFacts uses the immutable snapshot without rereading mutated facts', async () => {
  const h = harness()
  const evidence = snapshot()
  assert.equal(Object.isFrozen(evidence), true)
  assert.equal(await h.guard('您买了37本书。', evidence), '您买了37本书。')
  assert.equal(await h.guard('您买了88本书。', evidence), '……这个我记不太清。')
  assert.equal(h.calls.facts, 0)
})

test('handleChat payload and both localAgent checks share the identical evidence object', async () => {
  const evidence = snapshot()
  const built = Object.freeze({ system: '固定人格\n' + evidence.ground, evidence })
  const capture = {
    buildSystemWithEvidence: () => built,
    which: 'local', needsToolsNow: false, userText: evidence.userText,
    preferIds: [], recallText: '', body: { stream: false, _evidence: { ground: 'untrusted' } },
    proactive: false, isTask: () => false,
    localDialogue: [{ role: 'user', content: evidence.userText }],
  }
  vm.createContext(capture)
  vm.runInContext(section('  const built = buildSystemWithEvidence(', '\n  // 本地路径走带工具的 agent 循环') + '\nthis.payload = payload', capture)
  assert.equal(capture.payload._evidence, evidence)
  assert.equal(capture.payload.messages[0].content, built.system)
  const h = harness()
  const result = await h.agent(capture.payload, { maxSteps: 1 })
  assert.equal(result.content, '您买了37本书。')
  assert.equal(h.calls.models, 1)
  assert.equal(h.calls.facts, 0)
  assert.equal(h.calls.evidence.length, 2)
  assert.ok(h.calls.evidence.every((entry) => entry === evidence))
})

test('localAgent rewrites and rechecks with the same full snapshot and current user', async () => {
  const evidence = snapshot('长'.repeat(500) + '您买了37本书。', '我今天买了52本书。')
  const h = harness({ draft: '您买了88本书。', rewritten: '您今天买了52本书。', personal: false })
  const result = await h.agent({ _evidence: evidence, messages: [{ role: 'user', content: evidence.userText }] }, { maxSteps: 1 })
  assert.equal(result.content, '您今天买了52本书。')
  assert.ok(h.calls.evidence.every((entry) => entry === evidence))
  assert.ok(h.calls.rewriteGround[0].includes('37本书'))
  assert.ok(h.calls.rewriteGround[0].includes('52本书'))
  assert.equal(h.calls.facts, 0)
})

test('localAgent preserves the conservative terminal response after a drifting rewrite', async () => {
  const evidence = snapshot()
  const h = harness({ draft: '您买了88本书。', rewritten: '您买了99本书。', personal: false })
  const result = await h.agent({ _evidence: evidence, messages: [{ role: 'user', content: evidence.userText }] }, { maxSteps: 1 })
  assert.equal(result.content, '……这个我记不太清。')
})

test('narrativeSensor only checks unsupported user-specific claims', () => {
  assert.deepEqual([...sensor.sense('您昨天喝了三杯咖啡。', '', '').drift].sort(), ['昨天', '三杯'].sort())
  assert.deepEqual(sensor.sense('您昨天喝了三杯咖啡。', '昨天三杯', '').drift, [])
  assert.deepEqual(sensor.sense('我今天喝了三杯咖啡。', '', '').drift, [])
})
