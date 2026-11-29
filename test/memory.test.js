'use strict'
// 记忆的「改」和「删」测试。
//
// 依据 MemCut（2610.21405）：删除不丢人，删了没删干净才丢人。
// 所以每个删除测试都必须验证两件事：主表没了、索引也没了。
//
// 用临时库（RINZE_DB 环境变量），绝不碰 data/rinze.db——
// 之前测试直接写生产库，把记忆搅浑了一次。

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rinze-mem-'))
process.env.RINZE_DB = path.join(TMP, 'test.db')

const mem = require('../memory')

function reset() {
  // 每条测试换一个库文件，避免相互影响
  try { fs.rmSync(process.env.RINZE_DB, { force: true }) } catch (_) {}
  delete require.cache[require.resolve('../memory')]
  return require('../memory')
}

test('update：改内容，主表和索引都要换', () => {
  const m = reset()
  const id = m.remember({ text: '我养了一只叫团子的猫', summary: '养猫' })
  const r = m.update(id, { text: '我养了一只叫年糕的猫', summary: '养猫改名' })
  assert.equal(r.ok, true)
  assert.equal(r.indexOk, true, '索引必须同步更新')
  assert.match(r.after.summary, /改名/)

  // 旧词搜不到，新词搜得到——这是「改干净了」的判据
  const oldHits = m.search('团子')
  assert.equal(oldHits.length, 0, '改完之后旧内容不该还能搜到')
  const newHits = m.search('年糕')
  assert.ok(newHits.length >= 1, '新内容要能搜到')
})

test('update：不存在的 id 要明确拒绝', () => {
  const m = reset()
  const r = m.update(99999, { summary: 'x' })
  assert.equal(r.ok, false)
  assert.match(r.reason, /不存在/)
})

test('forget：删掉之后主表和索引都没有残留', () => {
  const m = reset()
  const id = m.remember({ text: '周五要去体检', summary: '体检' })
  const r = m.forget(id)
  assert.equal(r.ok, true)
  assert.deepEqual(r.verified, { row: 0, index: 0 })
  assert.equal(m.search('体检').length, 0, '删完不该还能搜到')
})

test('forget：重复删除要明确说已经没了', () => {
  const m = reset()
  const id = m.remember({ text: '临时的事', summary: '临时' })
  m.forget(id)
  const again = m.forget(id)
  assert.equal(again.ok, false)
  assert.match(again.reason, /不存在|删过/)
})

test('forgetMatching：默认只列候选，不动手', () => {
  const m = reset()
  m.remember({ text: '关于搬家的第一件事', summary: '搬家一' })
  m.remember({ text: '关于搬家的第二件事', summary: '搬家二' })
  const r = m.forgetMatching('搬家')
  assert.equal(r.dryRun, true)
  assert.ok(r.candidates.length >= 2, '应该列出候选')
  // 没动手，所以还能搜到
  assert.ok(m.search('搬家').length >= 2)
})

test('forgetMatching：真删要逐条验证', () => {
  const m = reset()
  m.remember({ text: '关于搬家的第一件事', summary: '搬家一' })
  m.remember({ text: '关于搬家的第二件事', summary: '搬家二' })
  const r = m.forgetMatching('搬家', { dryRun: false })
  assert.equal(r.ok, true)
  assert.ok(r.removed.length >= 2)
  assert.equal(r.failed.length, 0)
  assert.equal(m.search('搬家').length, 0)
})

test('forgetFact：删事实并验证', () => {
  const m = reset()
  m.setFact('喜欢的饮料', '美式')
  const r = m.forgetFact('喜欢的饮料')
  assert.equal(r.ok, true)
  assert.equal(r.value, '美式')
  assert.equal(r.verified, 0)
  assert.equal(m.facts().some((f) => f.key === '喜欢的饮料'), false)
})

test('forgetFact：不存在的事实要拒绝', () => {
  const m = reset()
  const r = m.forgetFact('不存在的东西')
  assert.equal(r.ok, false)
  assert.match(r.reason, /没有/)
})

test('测试不会碰生产库（RINZE_DB 生效）', () => {
  const m = reset()
  assert.match(m.DB_FILE, /rinze-mem-/, 'DB_FILE 应该是临时目录里的')
})

test.after(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (_) {}
})

// —— 记忆压力与整理（MemGPT）——

test('pressure 返回结构完整', () => {
  const m = require('../memory')
  const p = m.pressure()
  assert.ok(['ok', 'warn', 'hard'].includes(p.level), 'level 只能是三档之一')
  assert.equal(typeof p.chars, 'number')
  assert.equal(typeof p.episodes, 'number')
})

test('consolidate 把老数据压成每日摘要，且不碰新数据', () => {
  // 这个用例要独立库，所以单独跑（见 scripts/check-memory-pressure.js）
  // 这里只验证函数存在且空库不炸
  const m = require('../memory')
  const r = m.consolidate({ beforeDays: 2 })
  assert.ok(typeof r.days === 'number')
  assert.ok(typeof r.episodes === 'number')
  assert.ok(typeof r.freed === 'number')
})
