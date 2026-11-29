'use strict'
// 共鸣场（MVP）：一个低维状态向量 → 导出 logit_bias 字典。
//
// 背景（2026-10-29 实测）：
//   llama-server 的 HTTP 接口原生支持 logit_bias，实测有效：
//     基线「红色」→ 加 +100 偏置「蓝色」→ 输出「蓝色」；
//     加 -100 偏置「红色」→ 输出「鲜红」（避开了那个 token）。
//   所以不需要重编 llama.cpp、不需要 llama-cpp-python、不额外吃显存。
//   这推翻了我之前「挂采样器得重编」的判断——那是对 llama_sampler_i 说的，
//   对 HTTP logit_bias 不成立。
//
// 但要诚实：PTM 那篇已经撤稿（arXiv 2512.20245，方法论错误），
// 「64 维流形共振」的具体数学不能照抄。这里只做最朴素的一版：
//   · 状态 = 最近发生的高惊奇度事件的词表分布（带指数衰减）
//   · 共振 = 当前状态里权重最高的若干 token → 作为正偏置
//   · 衰减 = γ^Δt，γ 默认 0.97/分钟（半小时后剩 0.4 左右）
//
// 目的是**能测**，不是能吹。测得出来就留，测不出来就删。

const fs = require('node:fs')
const path = require('node:path')
const { SHARED } = require('./lib')

const GAMMA = Number(process.env.RINZE_RESONANCE_GAMMA || 0.97) // 每分钟衰减
const DEFAULT_BIAS = Number(process.env.RINZE_RESONANCE_BIAS || 2.5)
const TOP_K = Number(process.env.RINZE_RESONANCE_TOPK || 12)

// 状态：token id → { w, at }
// w 是权重（0..N），at 是最后一次被强化的时间戳（ms）
let state = new Map()

function decayTo(now) {
  for (const [id, v] of state) {
    const minutes = Math.max(0, (now - v.at) / 60000)
    v.w *= Math.pow(GAMMA, minutes)
    if (v.w < 0.02) state.delete(id)
  }
}

/**
 * 记录一个"高惊奇度"事件：这些 token 代表刚发生的重要事。
 * @param {number[]} tokenIds
 * @param {number} weight 1 是普通，3 是"很意外"
 */
function touch(tokenIds, weight = 1) {
  const now = Date.now()
  decayTo(now)
  for (const id of tokenIds) {
    const n = Number(id)
    if (!Number.isFinite(n)) continue
    const cur = state.get(n) || { w: 0, at: now }
    cur.w += weight
    cur.at = now
    state.set(n, cur)
  }
  // 只留最强的 64 个，防止爆炸
  const sorted = [...state.entries()].sort((a, b) => b[1].w - a[1].w).slice(0, 64)
  state = new Map(sorted)
}

/** 导出 logit_bias：把当前最强的若干 token 作为正偏置 */
function bias({ topK = TOP_K, scale = DEFAULT_BIAS } = {}) {
  const now = Date.now()
  decayTo(now)
  const top = [...state.entries()].sort((a, b) => b[1].w - a[1].w).slice(0, topK)
  if (!top.length) return null
  const max = top[0][1].w || 1
  const out = {}
  for (const [id, v] of top) {
    // 归一到 0.2..1，乘上 scale，避免偏置过大导致复读
    const frac = Math.max(0.2, v.w / max)
    out[String(id)] = Number((frac * scale).toFixed(3))
  }
  return out
}

function snapshot() {
  const now = Date.now()
  decayTo(now)
  return [...state.entries()]
    .sort((a, b) => b[1].w - a[1].w)
    .map(([id, v]) => ({ token: id, weight: Number(v.w.toFixed(3)), ageSec: Math.round((now - v.at) / 1000) }))
}

function clear() {
  state = new Map()
}

function save() {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.writeFileSync(path.join(SHARED, 'resonance.json'), JSON.stringify(snapshot(), null, 1), 'utf8')
  } catch (_) {}
}

module.exports = { touch, bias, snapshot, clear, save, GAMMA, DEFAULT_BIAS, TOP_K }
