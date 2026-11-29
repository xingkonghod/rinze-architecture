'use strict'
// 记录：对话流水写 shared/transcript.jsonl（只追加，不重写）。
// 同时把这一轮写进记忆库（data/rinze.db），这样「明天她还记得」。

const fs = require('node:fs')
const path = require('node:path')
const { SHARED } = require('../lib')

// ---------------- 记录 ----------------

function rememberTurn(user, assistant) {
  try {
    const mem = require('../memory')
    const u = String(user || '').trim()
    const a = String(assistant || '').trim()
    if (u) mem.remember({ text: u, summary: u.slice(0, 60), kind: 'chat', who: 'user', source: 'user_said' })
    if (a) mem.remember({ text: a, summary: a.slice(0, 60), kind: 'chat', who: 'rinze', source: 'rinze_said' })
    mem.touchBond()
    mem.bumpDaily()
  } catch (_) {
    // 记不住也不能影响回话
  }
}

function logTurn(user, assistant, ms, backend) {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.appendFileSync(
      path.join(SHARED, 'transcript.jsonl'),
      JSON.stringify({ t: new Date().toISOString(), user, assistant, via: 'brain:' + backend, ms }) + '\n',
      'utf8',
    )
  } catch (_) {}
  rememberTurn(user, assistant)
}

module.exports = { logTurn, rememberTurn }
