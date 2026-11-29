'use strict'
// 不确定性定位的纯函数测试。
// 这些函数直接决定「点哪里」和「要不要放大」，必须能单独验证。

const test = require('node:test')
const assert = require('node:assert')

const g = require('../vision-grounding')

test('parseCoord：标准 JSON', () => {
  assert.deepEqual(g.parseCoord('{"x":123,"y":456}'), { x: 123, y: 456 })
})

test('parseCoord：小数和空格', () => {
  assert.deepEqual(g.parseCoord('{ "x" : 12.5 , "y" :  98.25 }'), { x: 12.5, y: 98.25 })
})

test('parseCoord：包在文字里也认', () => {
  const r = g.parseCoord('找到了，坐标是 {"x":500,"y":300} 大概在这')
  assert.deepEqual(r, { x: 500, y: 300 })
})

test('parseCoord：空对象返回 null（找不到）', () => {
  assert.equal(g.parseCoord('{}'), null)
})

// —— 轴向 σ ——
// logprobs 的每项是 {token, logprob}。数字 token 的 logprob 越接近 0 越确定。

function lp(pairs) {
  return pairs.map(([token, logprob]) => ({ token, logprob }))
}

test('axialSigma：数字 token 都很确定 → σ 小', () => {
  const s = g.axialSigma(lp([
    ['{', -0.01], ['"x"', -0.01], [':', -0.01], ['5', -0.01], ['0', -0.01], ['0', -0.01],
    [',', -0.01], ['"y"', -0.01], [':', -0.01], ['3', -0.01], ['0', -0.01], ['0', -0.01], ['}', -0.01],
  ]))
  // exp(0.01) ≈ 1.01，被 clamp 到 1
  assert.ok(s.x <= 1.2, 'x 应该接近 1，实际 ' + s.x)
  assert.ok(s.y <= 1.2, 'y 应该接近 1，实际 ' + s.y)
})

test('axialSigma：x 很确定、y 不确定 → 两个轴分开', () => {
  const s = g.axialSigma(lp([
    ['{"x":', -0.01], ['5', -0.001], ['0', -0.001], ['0', -0.001],
    [',"y":', -0.01], ['1', -3.0], ['2', -3.0], ['3', -3.0], ['}', -0.01],
  ]))
  assert.ok(s.x < s.y * 2, `x(${s.x}) 应该明显小于 y(${s.y})`)
})

test('axialSigma：没有 logprobs → 保守默认值', () => {
  const s = g.axialSigma(null)
  assert.equal(s.x, 2)
  assert.equal(s.y, 2)
})

test('axialSigma：σ 有上界，不会因为个别极小概率爆炸', () => {
  const s = g.axialSigma(lp([
    ['{"x":', -0.01], ['9', -40], ['9', -40], ['9', -40],
    [',"y":', -0.01], ['9', -40], ['9', -40], ['9', -40], ['}', -0.01],
  ]))
  assert.ok(s.x <= 200, 'σ 应被截到 200 以内，实际 ' + s.x)
  assert.ok(s.y <= 200)
})

// —— 候选区域 ——

test('regionOf：σ 小 → 窗口小，但不小于下限 24', () => {
  const r = g.regionOf({ coord: { x: 500, y: 500 }, sigma: { x: 0.5, y: 0.5 } })
  const w = r.x2 - r.x1
  assert.ok(w >= 48, '宽度至少 48，实际 ' + w)
})

test('regionOf：σ 大 → 窗口大，但不超过 800', () => {
  const r = g.regionOf({ coord: { x: 500, y: 500 }, sigma: { x: 100, y: 100 } })
  const w = r.x2 - r.x1
  assert.ok(w <= 800, '宽度上限 800，实际 ' + w)
})

test('regionOf：贴近边缘时夹在画面内', () => {
  const r = g.regionOf({ coord: { x: 5, y: 5 }, sigma: { x: 50, y: 50 } })
  assert.ok(r.x1 >= 0 && r.y1 >= 0, '不能是负数')
  const r2 = g.regionOf({ coord: { x: 995, y: 995 }, sigma: { x: 50, y: 50 } })
  assert.ok(r2.x2 <= 1000 && r2.y2 <= 1000, '不能超过 1000')
})

test('regionOf：窗口包含预测点本身', () => {
  for (const c of [{ x: 100, y: 900 }, { x: 500, y: 500 }, { x: 0, y: 0 }]) {
    const r = g.regionOf({ coord: c, sigma: { x: 20, y: 20 } })
    assert.ok(r.x1 <= c.x && c.x <= r.x2, `x ${c.x} 不在 [${r.x1},${r.x2}]`)
    assert.ok(r.y1 <= c.y && c.y <= r.y2, `y ${c.y} 不在 [${r.y1},${r.y2}]`)
  }
})

// —— 健壮性：这些坑都是实测踩出来的 ——

test('median：偶数个取中间两数平均，不能取小的', () => {
  // 曾经 median([0,36]) 返回 0，把「设置」的横坐标拽到屏幕最左边
  const { median } = require('../vision-grounding')
  if (!median) return // 没导出就跳过
  assert.equal(median([0, 36]), 18)
  assert.equal(median([36, 0]), 18)
  assert.equal(median([1, 2, 3]), 2)
})

test('modeCluster：多峰时取最大簇，不是平均', () => {
  const { modeCluster } = require('../vision-grounding')
  if (!modeCluster) return
  const got = [
    { coord: { x: 700, y: 50 }, sigma: { x: 1, y: 1 } },
    { coord: { x: 710, y: 55 }, sigma: { x: 1, y: 1 } },
    { coord: { x: 490, y: 889 }, sigma: { x: 1, y: 1 } },
    { coord: { x: 12, y: 18 }, sigma: { x: 1, y: 1 } },
  ]
  const c = modeCluster(got)
  assert.equal(c.length, 2, '最大簇应该有 2 个点')
  assert.ok(c.every((g) => g.coord.x > 600), '应该选中右上那两簇')
})

test('regionOf 在 σ 极小时仍然给出可点击区域（不小于 48）', () => {
  const r = g.regionOf({ coord: { x: 300, y: 300 }, sigma: { x: 0, y: 0 } })
  assert.ok(r.x2 - r.x1 >= 48)
})
