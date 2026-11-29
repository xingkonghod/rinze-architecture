'use strict'
// 心跳规则测试：什么时候该主动开口，什么时候不该。
// 这些规则直接决定她会不会烦人，必须可测。

const test = require('node:test')
const assert = require('node:assert')

const hb = require('../heartbeat')

function state(over = {}) {
  return Object.assign(
    { lastSpoke: 0, lastTrigger: '', today: '', todayCount: 0, lastTalkSeen: '' },
    over,
  )
}

function at(h, m = 0) {
  const d = new Date()
  d.setHours(h, m, 0, 0)
  return d
}

function todayKey(d) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

test('今天还没聊过 → 问候', () => {
  const now = at(15)
  const got = hb.decide(state({ today: todayKey(now) }), now, 0)
  assert.equal(got, 'first-today')
})

test('昨天聊过，今天还没 → 也是问候', () => {
  const now = at(15)
  const yesterday = now.getTime() - 26 * 3600 * 1000
  const got = hb.decide(state({ today: todayKey(now) }), now, yesterday)
  assert.equal(got, 'first-today')
})

test('3 分钟前刚聊 → 不插嘴', () => {
  const now = at(15)
  const got = hb.decide(state({ today: todayKey(now), lastTalkSeen: todayKey(now) }),
    now, now.getTime() - 3 * 60000)
  assert.equal(got, null)
})

test('安静 2 小时 → 说一句', () => {
  const now = at(15)
  const got = hb.decide(state({ today: todayKey(now), lastTalkSeen: todayKey(now) }),
    now, now.getTime() - 2 * 3600 * 1000)
  assert.equal(got, 'quiet')
})

test('冷却期内 → 不说', () => {
  const now = at(15)
  const got = hb.decide(
    state({ today: todayKey(now), lastTalkSeen: todayKey(now), lastSpoke: now.getTime() - 5 * 60000 }),
    now, now.getTime() - 2 * 3600 * 1000,
  )
  assert.equal(got, null)
})

test('今天说满 6 次 → 不说', () => {
  const now = at(15)
  const got = hb.decide(
    state({ today: todayKey(now), lastTalkSeen: todayKey(now), todayCount: 6 }),
    now, now.getTime() - 2 * 3600 * 1000,
  )
  assert.equal(got, null)
})

test('深夜还醒着 → 提一句', () => {
  const now = at(23, 40)
  const got = hb.decide(state({ today: todayKey(now), lastTalkSeen: todayKey(now) }),
    now, now.getTime() - 30 * 60000)
  assert.equal(got, 'late-night')
})

test('早上 6 点不会问候（太早）', () => {
  const now = at(6)
  const got = hb.decide(state({ today: todayKey(now) }), now, 0)
  assert.equal(got, null)
})
