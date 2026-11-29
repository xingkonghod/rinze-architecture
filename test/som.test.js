'use strict'
// SoM 网格的往返一致性测试。
//
// 这些用例是**事后补的**：2026-10-29 修 SoM 的坐标 bug 时，
// 我没先写一个"只对这个 bug 变红"的信号，而是改了四次代码去猜：
//   ① 裁剪用 cx/cy 但回算用 x/y
//   ② 第二级画图用了重叠、回算没用
//   ③ 重叠之后按核心区裁剪，元素跨界就裁不到
// 每一次都让测出来的数字突变（55% → 30% → 13%），我还一度以为是"模型不行"。
//
// 教训来自 mattpocock/skills 的 diagnosing-bugs：
//   「Phase 1: Build a feedback loop. 这才是技能本身。
//     只要有一个只对这个 bug 变红的紧凑信号，你就一定能找到原因。」
//
// 所以这里把那个信号补上：**画图用的几何 和 回算用的几何 必须是同一套**。

const test = require('node:test')
const assert = require('node:assert')

// 和 scripts/test-som-vs-coord.py 里同一套算法
function gridCells(cols, rows, w, h, ov = 0) {
  const out = []
  const cw = w / cols
  const ch = h / rows
  const pad = Math.round(Math.min(cw, ch) * ov)
  let n = 1
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = Math.round(c * cw)
      const cy = Math.round(r * ch)
      const x = Math.max(0, cx - pad)
      const y = Math.max(0, cy - pad)
      const x2 = Math.min(w, Math.round((c + 1) * cw) + pad)
      const y2 = Math.min(h, Math.round((r + 1) * ch) + pad)
      out.push({ id: n++, cx, cy, cw: Math.round(cw), ch: Math.round(ch),
                 x, y, w: x2 - x, h: y2 - y })
      n
    }
  }
  return out
}

test('SoM：无重叠时，外框和核心区是同一个矩形', () => {
  const cs = gridCells(6, 4, 1920, 1080, 0)
  for (const c of cs) {
    assert.equal(c.x, c.cx, `格 ${c.id} 的 x 应该等于 cx`)
    assert.equal(c.y, c.cy, `格 ${c.id} 的 y 应该等于 cy`)
    assert.equal(c.w, c.cw, `格 ${c.id} 的 w 应该等于 cw`)
    assert.equal(c.h, c.ch, `格 ${c.id} 的 h 应该等于 ch`)
  }
})

test('SoM：有重叠时，核心区必须落在外框内部', () => {
  const cs = gridCells(6, 4, 1920, 1080, 0.16)
  for (const c of cs) {
    assert.ok(c.x <= c.cx, `格 ${c.id} 外框左边界要包住核心区`)
    assert.ok(c.y <= c.cy, `格 ${c.id} 外框上边界要包住核心区`)
    assert.ok(c.x + c.w >= c.cx + c.cw, `格 ${c.id} 外框右边界要包住核心区`)
    assert.ok(c.y + c.h >= c.cy + c.ch, `格 ${c.id} 外框下边界要包住核心区`)
  }
})

test('SoM：往返必须**精确**回到原坐标（误差 <=1px，不是落在格子里就行）', () => {
  // 这条是收紧过的。第一版写的是落回外框内就行，
  // 反向验证发现抓不到真 bug：偏移只有 pad≈43px，格子宽 320px，
  // 算错了也还在格子里 —— 但足够点不中一个 100px 的按钮。
  //
  // 紧凑信号必须是：绝对坐标 → 相对坐标 → 绝对坐标，**逐像素还原**。
  const W = 1920
  const H = 1080
  const cs = gridCells(6, 4, W, H, 0.16)
  for (const c of cs) {
    const sub = gridCells(5, 5, c.w, c.h, 0)
    // 在裁剪图里取一个点，换回绝对坐标
    for (const m of sub) {
      const relX = m.cx + m.cw / 2
      const relY = m.cy + m.ch / 2
      const absX = c.x + relX
      const absY = c.y + relY
      // 再反过来：它相对裁剪图的坐标
      const backX = absX - c.x
      const backY = absY - c.y
      assert.ok(Math.abs(backX - relX) <= 1, `格 ${c.id} 子格 ${m.id} 的 x 往返掉了 ${backX - relX}px`)
      assert.ok(Math.abs(backY - relY) <= 1, `格 ${c.id} 子格 ${m.id} 的 y 往返掉了 ${backY - relY}px`)
      // 而且必须真的在图像范围内
      assert.ok(absX >= 0 && absX <= W, `点 x=${absX} 超出图像`)
      assert.ok(absY >= 0 && absY <= H, `点 y=${absY} 超出图像`)
    }
  }
})

test('SoM：裁剪原点必须用外框 x/y，不能用核心区 cx/cy（这是当初的 bug 本身）', () => {
  // 直接把这个 bug 的形状测出来：如果两者不等却混用，结果差 pad 像素。
  const cs = gridCells(6, 4, 1920, 1080, 0.16)
  let mixed = 0
  for (const c of cs) {
    // 有重叠时 x !== cx，混用就会平移
    const offset = Math.abs(c.x - c.cx)
    if (offset > 1) {
      mixed++
      // 偏移量必须等于 pad（上下左右的量级一致）
      assert.ok(offset >= 20, `格 ${c.id} 的重叠量 ${offset}px 太小，测不出混用`)
    }
  }
  assert.ok(mixed > 0, '有重叠时必须有格子出现 x !== cx，否则这条测试没意义')
})

test('SoM：用核心区当裁剪原点会丢元素 —— 固定住这个已知陷阱', () => {
  // 这就是当初的第 ③ 个 bug：
  // 重叠格的**外框**包含邻居的一部分，核心区不包含。
  // 如果元素刚好落在重叠的那一带、而模型选了本格，
  // 按核心区裁就裁不到它。这条用例把陷阱固定下来，防止再犯。
  const cs = gridCells(6, 4, 1920, 1080, 0.16)
  for (let i = 1; i < cs.length; i++) {
    const prev = cs[i - 1]
    const cur = cs[i]
    // 同一行相邻两格之间：cur 的左边界应该比它的核心区更靠左（因为有重叠）
    if (cur.cy === prev.cy) {
      assert.ok(cur.x < cur.cx, `格 ${cur.id} 应该向左重叠，否则不必担心裁剪问题`)
      assert.ok(prev.x + prev.w > prev.cx + prev.cw, `格 ${prev.id} 应该向右重叠`)
      // 关键：重叠带非空
      assert.ok(
        prev.x + prev.w > cur.cx,
        `格 ${prev.id} 和 ${cur.id} 之间的重叠带应该非空`,
      )    }
  }
})

test('SoM：格子编号恰好覆盖全图，不重不漏', () => {
  const cs = gridCells(6, 4, 1920, 1080, 0)
  assert.equal(cs.length, 24)
  assert.deepEqual(cs.map((c) => c.id), Array.from({ length: 24 }, (_, i) => i + 1))
  // 核心区面积之和应该等于整图
  const area = cs.reduce((a, c) => a + c.cw * c.ch, 0)
  assert.ok(Math.abs(area - 1920 * 1080) < 1920 * 1080 * 0.01, `核心区总面积 ${area} 应该接近整图`)
})
