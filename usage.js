'use strict'
// 用量记账：每次云端（和可选的本地）调用都写一行，事后能算钱。
//
// 为什么要有：
//   2026-10-28 用户问「跑云端花了我多少钱」，我只能给一个估数——
//   因为 brain 里 token 用量是写死的 `usage: { prompt_tokens: 0, ... }`，
//   云端聊天一分钱都没记。执行器那边有记账（21 个任务共 0.0215 元），
//   但那只覆盖多步任务，日常聊天全漏了。
//
// 记在哪：shared/usage.jsonl，一行一个 JSON，追加写，不锁不事务——
//   这个文件只用来算账，丢几行无所谓，不值得为它冒破坏主流程的险。
//
// 价格：按 DeepSeek 的公开价（美元/百万 token），汇率写死在下面。
//   命中缓存的输入便宜 50 倍，这个差别必须分开记，否则会高估。

const fs = require('node:fs')
const path = require('node:path')
const { SHARED } = require('./lib')

const FILE = path.join(SHARED, 'usage.jsonl')

// DeepSeek 定价（USD / 1M tokens），2026-10 时点
const PRICE = {
  in_miss: 0.15,
  in_hit: 0.003,
  out: 0.6,
}
const USD_TO_CNY = Number(process.env.RINZE_USD_CNY || 7.1)

function yuan(promptMiss, promptHit, completion) {
  const usd =
    (promptMiss / 1e6) * PRICE.in_miss +
    (promptHit / 1e6) * PRICE.in_hit +
    (completion / 1e6) * PRICE.out
  return usd * USD_TO_CNY
}

/**
 * 记一笔。
 * @param {object} o
 *   provider  'cloud' | 'local'
 *   model     模型名
 *   route     从哪来的（'brain' / 'agent' / 'eye' …）
 *   usage     OpenAI 形状 {prompt_tokens, completion_tokens, prompt_cache_hit_tokens?}
 */
function record({ provider = 'cloud', model = '', route = '', usage = {} } = {}) {
  try {
    const prompt = Number(usage.prompt_tokens ?? usage.prompt ?? 0) || 0
    const completion = Number(usage.completion_tokens ?? usage.completion ?? 0) || 0
    // DeepSeek 把命中缓存的输入单独放在 prompt_cache_hit_tokens
    const hit = Number(usage.prompt_cache_hit_tokens ?? usage.cached ?? 0) || 0
    const miss = Math.max(0, prompt - hit)
    const isCloud = provider === 'cloud'
    const cost = isCloud ? yuan(miss, hit, completion) : 0
    const line = {
      t: new Date().toISOString(),
      provider,
      model,
      route,
      prompt,
      hit,
      completion,
      cost: Number(cost.toFixed(6)),
    }
    fs.mkdirSync(SHARED, { recursive: true })
    fs.appendFileSync(FILE, JSON.stringify(line) + '\n', 'utf8')
    return line
  } catch (_) {
    // 记账失败绝不影响主流程
    return null
  }
}

function readAll() {
  try {
    return fs
      .readFileSync(FILE, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch (_) {
          return null
        }
      })
      .filter(Boolean)
  } catch (_) {
    return []
  }
}

function summarize({ since } = {}) {
  let rows = readAll()
  if (since) {
    const t0 = Date.parse(since)
    if (Number.isFinite(t0)) rows = rows.filter((r) => Date.parse(r.t) >= t0)
  }
  const byDay = {}
  const byRoute = {}
  const byProvider = {}
  let cost = 0
  let prompt = 0
  let hit = 0
  let completion = 0
  for (const r of rows) {
    cost += r.cost || 0
    prompt += r.prompt || 0
    hit += r.hit || 0
    completion += r.completion || 0
    const day = String(r.t).slice(0, 10)
    byDay[day] = byDay[day] || { calls: 0, cost: 0, prompt: 0, completion: 0 }
    byDay[day].calls++
    byDay[day].cost += r.cost || 0
    byDay[day].prompt += r.prompt || 0
    byDay[day].completion += r.completion || 0
    const rt = r.route || '(未知)'
    byRoute[rt] = byRoute[rt] || { calls: 0, cost: 0 }
    byRoute[rt].calls++
    byRoute[rt].cost += r.cost || 0
    const pv = r.provider || '(未知)'
    byProvider[pv] = byProvider[pv] || { calls: 0, cost: 0, prompt: 0, completion: 0 }
    byProvider[pv].calls++
    byProvider[pv].cost += r.cost || 0
    byProvider[pv].prompt += r.prompt || 0
    byProvider[pv].completion += r.completion || 0
  }
  return { calls: rows.length, cost, prompt, hit, completion, byDay, byRoute, byProvider }
}

module.exports = { record, summarize, readAll, FILE, PRICE, USD_TO_CNY }
