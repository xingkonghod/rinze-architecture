'use strict'
// 工具审计：每次工具调用都留一行，事后能查「她到底做了什么」。
// 不记录完整密钥/令牌；只留可核对的动作和截断后的结果。

const fs = require('node:fs')
const path = require('node:path')
const { SHARED } = require('./lib')

const FILE = path.join(SHARED, 'tool-audit.jsonl')
const MAX = 2000

function redact(s, max = MAX) {
  let t = String(s == null ? '' : s)
  t = t.replace(/sk-[A-Za-z0-9_-]{10,}/g, 'sk-***')
  t = t.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
  t = t.replace(/("?(?:apiKey|api_key|token|authorization|password|secret|backup\.key)"?\s*[:=]\s*")[^"]+"/gi, '$1***"')
  return t.length > max ? t.slice(0, max) + '…' : t
}

function record({ source = 'brain', tool = '', args = {}, result = '', ms = 0, critic = null } = {}) {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    // 防止无限增长：超过 5MB 轮换一份
    try {
      if (fs.statSync(FILE).size > 5 * 1024 * 1024) fs.renameSync(FILE, FILE + '.1')
    } catch (_) {}
    const line = {
      t: new Date().toISOString(),
      source,
      tool,
      args: redact(JSON.stringify(args || {})),
      result: redact(result),
      ms: Math.round(Number(ms) || 0),
      critic: critic || null,
    }
    fs.appendFileSync(FILE, JSON.stringify(line) + '\n', 'utf8')
  } catch (_) {
    // 审计失败不能影响主流程
  }
}

module.exports = { record, redact, FILE }
