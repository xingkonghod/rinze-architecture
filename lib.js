'use strict'
// 共享小工具：无依赖、无副作用。

const fs = require('node:fs')
const path = require('node:path')

const ROOT = __dirname
// RINZE_SHARED 只给测试隔离用；生产不要设。
const SHARED = process.env.RINZE_SHARED
  ? path.resolve(process.env.RINZE_SHARED)
  : path.join(ROOT, 'shared')

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const readText = (p, fb = '') => {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch (_) {
    return fb
  }
}

const pad = (n) => String(n).padStart(2, '0')

function safeParse(raw) {
  try {
    return JSON.parse(raw || '{}')
  } catch (_) {
    return {}
  }
}

// 出问题时要能事后查：失败原因写 shared/brain.log
function brainLog(...parts) {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.appendFileSync(path.join(SHARED, 'brain.log'), new Date().toISOString() + '\t' + parts.join('\t') + '\n', 'utf8')
  } catch (_) {}
}

module.exports = { ROOT, SHARED, wait, readText, pad, safeParse, brainLog }
