'use strict'
// SoM（Set-of-Marks）：让模型选编号，不吐坐标。
//
// 依据 GUI-Actor 那篇：坐标回归有量化误差，改成「离散编号选择」能绕开。
// 我们之前也量过——σ 大（坐标散布大）的样本正确率是 0%。
//
// 这一版不用 UIA/控件检测，用的是**两级网格**：
//   第一级：把图切成 GRID1（默认 6×4），画上编号 [1]..[24]，问模型「目标在第几格」
//   第二级：把那一格裁出来放大，再切 GRID2（默认 5×5），再问一次
//   最终坐标 = 第二级选中格的中心
//
// 为什么两级够：3840×2160 切成 6×4 后每格 640×540，再切 5×5 每格 128×108。
// 日常按钮 100-200 px 宽，落在 128×108 的格子里精度就够点了。
// （真要更高精度再加一级，或者对上 UIA 的精确矩形。）

const llm = require('./llm')
const ENDPOINT = process.env.RINZE_LLAMACPP || 'http://127.0.0.1:11600'

const GRID1 = Number(process.env.RINZE_SOM_GRID1 || 6)
const GRID1_Y = Number(process.env.RINZE_SOM_GRID1_Y || 4)
const GRID2 = Number(process.env.RINZE_SOM_GRID2 || 5)

// 只依赖 sharp 太重，用 canvas 也没有。这里用 SVG 叠编号再让调用方截图？
// 不行——我们是在已有图上画。用最朴素的办法：把图交给调用方，
// 这里只算网格坐标和提示词，画图由调用方（PIL/浏览器）做。
//
// 所以本模块负责三件事：
//   cells(grid, w, h)      算出每个格子的矩形
//   prompt(ids)            构造「从这些编号里选一个」的提示词
//   parseId(text, ids)     从回答里抠出编号，校验合法性
//   resolve(id, cells)     编号 → 像素矩形 + 中心点

function cells(cols, rows, w, h) {
  const out = []
  const cw = w / cols
  const ch = h / rows
  let n = 1
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      out.push({
        id: n++,
        x: Math.round(c * cw),
        y: Math.round(r * ch),
        w: Math.round(cw),
        h: Math.round(ch),
      })
    }
  }
  return out
}

function prompt(target, ids) {
  return (
    `图上的区域被划成若干格子，每格上标了一个编号。\n` +
    `请找出「${target}」所在的格子，只回答那个编号（1-${ids}）。\n` +
    `找不到就回答 0。不要解释。`
  )
}

function parseId(text, maxId) {
  const t = String(text || '')
  const m = t.match(/\d+/)
  if (!m) return null
  const n = Number(m[0])
  if (!Number.isFinite(n)) return null
  if (n === 0) return 0 // 明确表示"找不到"
  if (n < 1 || n > maxId) return null
  return n
}

function center(cell) {
  return { x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 }
}

/**
 * 两级网格定位。
 * @param {object} o
 *   image    { b64, width, height }  —— 调用方已经画好编号的图（第一级）
 *   cropCell (cell) => Promise<{ b64, width, height }>  —— 裁第二级的图
 *   target   要找的东西
 *   draw     (cols, rows) => Promise<{b64,...}>  —— 可选：由调用方负责画编号
 * @returns {{ point, level1, level2, ok }}
 */
async function locate2(o) {
  const { draw, cropCell, target, width, height } = o
  const c1 = cells(GRID1, GRID1_Y, width, height)
  const img1 = await draw(GRID1, GRID1_Y)
  const r1 = await llm.chat({
    messages: [{ role: 'user', content: prompt(target, c1.length), images: [img1.b64] }],
    temperature: 0,
    maxTokens: 16,
  })
  const id1 = parseId(r1.content, c1.length)
  if (!id1) return { ok: false, reason: id1 === 0 ? '第一级没找到' : '第一级回答不合法', level1: r1.content }

  const cell1 = c1.find((c) => c.id === id1)
  const img2 = await cropCell(cell1, GRID2)
  const c2 = cells(GRID2, GRID2, img2.width, img2.height)
  const r2 = await llm.chat({
    messages: [{ role: 'user', content: prompt(target, c2.length), images: [img2.b64] }],
    temperature: 0,
    maxTokens: 16,
  })
  const id2 = parseId(r2.content, c2.length)
  if (!id2) return { ok: false, reason: id2 === 0 ? '第二级没找到' : '第二级回答不合法', level1: r1.content, level2: r2.content }

  const cell2 = c2.find((c) => c.id === id2)
  // 第二级坐标是相对裁剪图的，要加回第一级的偏移
  const point = {
    x: cell1.x + cell2.x + cell2.w / 2,
    y: cell1.y + cell2.y + cell2.h / 2,
  }
  return { ok: true, point, level1: id1, level2: id2, cell1, cell2 }
}

module.exports = { cells, prompt, parseId, center, locate2, GRID1, GRID1_Y, GRID2 }
