'use strict'
// 心跳：让她在你没说话的时候也可能开口。
//
// 这里的分工是刻意的：
//   **规则决定「什么时候」**，模型只决定「说什么」。
// 反过来（让模型每 10 秒判断一次该不该说话）有两个问题：烧算力、而且没人管得住
// 它会一直说。规则是硬的，模型是软的。
//
// 触发条件（满足任一，且过了冷却）：
//   · 今天第一次见：问候一句
//   · 你安静了很久：问一句
//   · 深夜你还在：提一句
//
// 不触发的硬条件：
//   · 3 分钟内有对话（你别打扰人家正聊着）
//   · 她正在说话（TTS 忙）
//   · 冷却期内（默认 30 分钟）
//   · 今天已经说过 6 次

const fs = require('node:fs')

const path = require('node:path')

const { SHARED, readText, safeParse, pad } = require('./lib')

const BRAIN = process.env.RINZE_BRAIN || 'http://127.0.0.1:11500'
const TTS = process.env.RINZE_TTS || 'http://127.0.0.1:8089'
const STATE_FILE = path.join(SHARED, 'heartbeat.json')

function authHeader() {
  try {
    const t = fs.readFileSync(path.join(SHARED, 'brain.token'), 'utf8').trim()
    return t ? { authorization: 'Bearer ' + t } : {}
  } catch (_) {
    return {}
  }
}

const TICK_MS = Number(process.env.RINZE_HB_TICK || 30000)      // 30 秒醒一次
const COOLDOWN_MS = Number(process.env.RINZE_HB_COOLDOWN || 30) * 60000
const QUIET_AFTER_MS = Number(process.env.RINZE_HB_QUIET || 45) * 60000
const MAX_PER_DAY = Number(process.env.RINZE_HB_MAX || 6)
const BUSY_MS = 3 * 60000

function loadState() {
  const j = safeParse(readText(STATE_FILE, '{}'))
  return {
    lastSpoke: j.lastSpoke || 0,
    lastTrigger: j.lastTrigger || '',
    today: j.today || '',
    todayCount: j.todayCount || 0,
    lastTalkSeen: j.lastTalkSeen || 0,
  }
}

function saveState(s) {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 1), 'utf8')
  } catch (_) {}
}

function todayKey() {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// 从记忆库拿最后一次对话时间（她自己说的也算，但只用来判断「多久没互动」）
function lastTalkAt() {
  try {
    const mem = require('./memory')
    const r = mem.recent(1)[0]
    return r ? Date.parse(r.ts) : 0
  } catch (_) {
    return 0
  }
}

function isTtsBusy() {
  // TTS 代理是同步的：正在合成时新请求会排队。
  // 这里不真的探测，只用「她刚说过话」来近似。
  return false
}

// ---------------- 规则 ----------------

// lastTalk 显式传进来（默认读记忆库），这样规则本身可以单独测
function decide(state, now, lastTalk) {
  const hour = now.getHours()
  const talk = lastTalk != null ? lastTalk : lastTalkAt()
  const quietFor = now.getTime() - (talk || now.getTime())
  const today = todayKey()

  if (state.today !== today) {
    state.today = today
    state.todayCount = 0
  }
  if (state.todayCount >= MAX_PER_DAY) return null
  if (now.getTime() - state.lastSpoke < COOLDOWN_MS) return null
  if (talk && now.getTime() - talk < BUSY_MS) return null   // 刚聊过，别插嘴
  // 今天已经聊过就记下来，免得每个 tick 都重新判断「今天第一次」
  if (talk && new Date(talk).toDateString() === now.toDateString()) state.lastTalkSeen = today

  // ① 今天第一次见：早上/白天才问候，半夜不吵
  if (state.lastTalkSeen !== today && hour >= 7 && hour <= 22) {
    if (!talk || new Date(talk).toDateString() !== new Date().toDateString()) {
      state.lastTalkSeen = today
      return 'first-today'
    }
  }

  // ② 安静太久（至少 45 分钟），白天和傍晚合适
  if (quietFor > QUIET_AFTER_MS && hour >= 8 && hour <= 22) {
    return 'quiet'
  }

  // ③ 深夜还醒着
  if ((hour >= 23 || hour <= 1) && quietFor > 20 * 60000) {
    return 'late-night'
  }

  return null
}

// ---------------- 说什么 ----------------

const PROMPTS = {
  'first-today': '（他今天还没跟你说过话。你想先开口。一句话，别问"有什么可以帮您"，也别报时间。）',
  quiet: '（他很久没出声了。你想说一句。可以问一句，也可以只是提一嘴你注意到的事。一句话。）',
  'late-night': '（很晚了，他还没睡。你想说一句。不要唠叨，不要命令他睡觉。一句话。）',
}

async function speak(kind) {
  const body = {
    messages: [{ role: 'user', content: PROMPTS[kind] }],
    stream: false,
  }
  const r = await fetch(`${BRAIN}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rinze-proactive': '1', ...authHeader() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  })
  if (!r.ok) throw new Error('brain ' + r.status)
  const j = await r.json()
  const line = String(j?.choices?.[0]?.message?.content || '').trim()
  if (!line) return null

  // 合成并播放
  try {
    const t = await fetch(`${TTS}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'irodori-tts', input: line, voice: 'rinze', response_format: 'wav' }),
      signal: AbortSignal.timeout(600000),
    })
    if (t.ok) {
      const buf = Buffer.from(await t.arrayBuffer())
      fs.writeFileSync(path.join(SHARED, `hb-${Date.now()}.wav`), buf)
    }
  } catch (_) {
    // 没声音也要把话记下来
  }
  return line
}

// ---------------- 主循环 ----------------

async function tick() {
  const state = loadState()
  const now = new Date()
  const kind = decide(state, now)
  if (!kind) return

  const line = await speak(kind)
  if (!line) return

  state.lastSpoke = Date.now()
  state.lastTrigger = kind
  state.todayCount = (state.todayCount || 0) + 1
  saveState(state)

  try {
    fs.appendFileSync(path.join(SHARED, 'heartbeat.log'),
      `${now.toISOString()}\t${kind}\t${line.replace(/\n/g, ' ')}\n`, 'utf8')
  } catch (_) {}
  console.log(`[hb] ${kind}: ${line.replace(/\n/g, ' ')}`)
}

async function main() {
  // 单实例守卫放在 main 里，测试 require 这个模块时不抢锁、不 exit。
  require('./singleton')('heartbeat')
  console.log(`[hb] 心跳启动：每 ${TICK_MS / 1000}s 一次，冷却 ${COOLDOWN_MS / 60000} 分钟，每天最多 ${MAX_PER_DAY} 次`)
  for (;;) {
    try {
      await tick()
    } catch (e) {
      console.log('[hb] 出错：' + String(e?.message || e).slice(0, 120))
    }
    await new Promise((r) => setTimeout(r, TICK_MS))
  }
}

if (require.main === module) main()
module.exports = { tick, decide, loadState }
