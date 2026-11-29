'use strict'

// 一次性提醒：落在 shared/reminders.json，重启后读回来重新排定时器。
// 结构：{ id, dueAt（毫秒时间戳）, text }
const fs = require('node:fs')
const path = require('node:path')

const FILE = path.join(__dirname, 'shared', 'reminders.json')
const LATE_GRACE_MS = 30 * 60000 // 关机期间错过的，30 分钟内补发

let notify = null
const timers = new Map() // id -> timeout

function setNotifier(fn) {
  notify = typeof fn === 'function' ? fn : null
}

function readAll() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    if (!Array.isArray(raw)) return []
    return raw.filter((r) => r && typeof r.text === 'string' && Number.isFinite(Number(r.dueAt)))
  } catch (_) {
    return []
  }
}

function writeAll(list) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify(list), 'utf8')
  } catch (_) {}
}

function fire(rem) {
  timers.delete(rem.id)
  writeAll(readAll().filter((r) => r.id !== rem.id))
  try {
    if (notify) notify({ text: rem.text })
  } catch (_) {}
}

function arm(rem) {
  const delay = Number(rem.dueAt) - Date.now()
  if (delay <= 0) return
  const t = setTimeout(() => fire(rem), delay)
  if (t.unref) t.unref()
  timers.set(rem.id, t)
}

function add(minutes, text) {
  const ms = Math.max(1000, Math.round(Number(minutes) * 60000))
  const rem = {
    id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    dueAt: Date.now() + ms,
    text: String(text || ''),
  }
  const list = readAll()
  list.push(rem)
  writeAll(list)
  arm(rem)
  return ms
}

function list() {
  return readAll().sort((a, b) => a.dueAt - b.dueAt)
}

function remove(id) {
  const before = readAll()
  const next = before.filter((r) => r.id !== id)
  const t = timers.get(id)
  if (t) {
    clearTimeout(t)
    timers.delete(id)
  }
  writeAll(next)
  return next.length !== before.length
}

// 启动时读回来重排；关机期间错过的，太久就不补了
function load() {
  const now = Date.now()
  const alive = []
  const late = []
  for (const r of readAll()) {
    const due = Number(r.dueAt)
    if (due <= now) {
      if (now - due < LATE_GRACE_MS) late.push(r)
      continue
    }
    alive.push(r)
    arm(r)
  }
  writeAll(alive)
  for (const r of late) setTimeout(() => fire(r), 1500)
  return alive.length
}

module.exports = { add, list, remove, load, setNotifier }
