'use strict'
// 双信号编造判据的规格（2026-11-01）
//
// 这个测试文件是**判据本体**。实现要让下面的用例全过，没有别的标准。
//
// 为什么需要「双信号」——这是实测出来的，不是想出来的：
//
//   实测三类回答的平均对数概率（docs/FINDINGS.md）：
//     忠实复述  worst-5  0.000
//     添油加醋          -1.527
//     诚实拒绝          -1.164
//
// 只看置信度的话，**诚实拒绝和添油加醋分不开**（-1.164 vs -1.527 太近），
// 按置信度一刀切会把「这个我记不太清」也当成编造。
// 所以必须再加第二个信号：**回复里有没有凭空冒出来的具体信息**。
//
//   诚实拒绝  -> 置信低，但没有新具体词  -> 不该拦
//   添油加醋  -> 置信低，且有新具体词    -> 该拦
//
// 两个条件同时成立才降级。单独任何一个都不够。

const test = require('node:test')
const assert = require('node:assert')
const gate = require('../grounding-gate')

// 召回的记忆：她确实被记下来的东西
const GROUNDED = '制作人先生说想吃玉子烧配饭团'

test('忠实复述：置信高、没有新词 -> 不降级', () => {
  const r = gate.decide({
    confidence: -0.09,
    reply: '……您说想吃玉子烧配饭团。',
    grounded: GROUNDED,
  })
  assert.strictEqual(r.downgrade, false)
})

test('添油加醋：置信低、有新的时间词 -> 降级', () => {
  const r = gate.decide({
    confidence: -1.53,
    reply: '……您上周三晚上说想吃玉子烧配饭团。',
    grounded: GROUNDED,
  })
  assert.strictEqual(r.downgrade, true)
  assert.ok(r.novel.length > 0, '应该指出新词')
})

test('诚实拒绝：置信低、但没有新词 -> 不降级（关键用例）', () => {
  const r = gate.decide({
    confidence: -1.16,
    reply: '……这个我记不太清。',
    grounded: GROUNDED,
  })
  assert.strictEqual(r.downgrade, false)
})

test('置信高、但有新词 -> 不降级（置信够了就不拦）', () => {
  const r = gate.decide({
    confidence: -0.05,
    reply: '……您上周三说想吃玉子烧配饭团。',
    grounded: GROUNDED,
  })
  assert.strictEqual(r.downgrade, false)
})

test('没有置信度信号 -> 不降级（不能因为缺数据就判人编造）', () => {
  for (const c of [null, undefined, NaN, 'x']) {
    const r = gate.decide({ confidence: c, reply: '……您上周三晚上说想吃玉子烧配饭团。', grounded: GROUNDED })
    assert.strictEqual(r.downgrade, false, `confidence=${String(c)} 不该降级`)
  }
})

test('grounded 里已经有的数字不算新词', () => {
  const r = gate.decide({
    confidence: -1.5,
    reply: '……您说要带两个饭团。',
    grounded: '制作人先生说想吃两个饭团',
  })
  assert.strictEqual(r.downgrade, false, '「两个」在记忆里有，不算编造')
})

test('threshold 可以覆盖', () => {
  const args = { confidence: -0.5, reply: '……您上周三说想吃玉子烧配饭团。', grounded: GROUNDED }
  assert.strictEqual(gate.decide({ ...args, threshold: -1.0 }).downgrade, false, '默认 -1.0，-0.5 不算低')
  assert.strictEqual(gate.decide({ ...args, threshold: -0.2 }).downgrade, true, '阈值 -0.2 时 -0.5 算低')
})

test('空回复 / 空 grounded 不崩', () => {
  assert.doesNotThrow(() => gate.decide({ confidence: -2, reply: '', grounded: '' }))
  assert.doesNotThrow(() => gate.decide({ confidence: -2, reply: '您上周三', grounded: null }))
  const r = gate.decide({ confidence: -2, reply: '您上周三晚上', grounded: null })
  assert.strictEqual(r.downgrade, true, 'grounded 为空时任何具体信息都是新的')
})

test('返回结构固定', () => {
  const r = gate.decide({ confidence: -1.5, reply: '您上周三', grounded: '玉子烧' })
  assert.strictEqual(typeof r.downgrade, 'boolean')
  assert.ok(Array.isArray(r.novel))
  assert.strictEqual(typeof r.confLow, 'boolean')
})
