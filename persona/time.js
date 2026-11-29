'use strict'
// 时间感：上次对话时间、时间差文案。状态在模块内，进程生命周期内有效。

const path = require('node:path')
const { SHARED, readText } = require('../lib')

// ---------------- 时间感 ----------------

let lastSeenAt = 0

function loadLastSeen() {
  try {
    const lines = readText(path.join(SHARED, 'transcript.jsonl')).trim().split('\n')
    const t = Date.parse(JSON.parse(lines[lines.length - 1]).t)
    if (Number.isFinite(t)) lastSeenAt = t
  } catch (_) {}
}

function gapText() {
  if (!lastSeenAt) return ''
  const mins = Math.round((Date.now() - lastSeenAt) / 60000)
  let gap = ''
  if (mins < 3) gap = '你们刚才还在说话'
  else if (mins < 60) gap = `距上次对话约 ${mins} 分钟`
  else {
    const hours = Math.round(mins / 60)
    gap = hours < 24 ? `距上次对话约 ${hours} 小时` : `距上次对话约 ${Math.round(hours / 24)} 天`
  }
  // 明确写成「背景信息，禁止提及」，否则模型喜欢拿它卖惨
  return `（背景：${gap}。**这是给你自己判断语气的，不是话题**。不要说出时间差，不要表达等待、等待多久、或「您来晚了」，也不要暗示对方很久没来。）`
}

function touch(ts) {
  lastSeenAt = ts
}

module.exports = { loadLastSeen, gapText, touch }
