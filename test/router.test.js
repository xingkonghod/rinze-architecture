'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { createRoute } = require('../router')

const auto = createRoute({ force: 'auto', cloudReady: () => true })
const offline = createRoute({ force: 'auto', cloudReady: () => false })

test('短闲聊 → local', () => {
  assert.equal(auto([{ role: 'user', content: '在吗' }]), 'local')
})

test('技术问题 → cloud', () => {
  assert.equal(auto([{ role: 'user', content: '这段代码一直报错，帮我分析一下为什么' }]), 'cloud')
})

test('要动手的话 → local（排在技术词前面）', () => {
  assert.equal(auto([{ role: 'user', content: '帮我打开浏览器看看这个报错' }]), 'local')
})

test('带图 → local', () => {
  assert.equal(auto([{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }]), 'local')
})

test('情感信号压过技术词 → local', () => {
  assert.equal(auto([{ role: 'user', content: '今天改了两版方案，累死了' }]), 'local')
})

test('超长文本 → cloud', () => {
  assert.equal(auto([{ role: 'user', content: '长'.repeat(500) }]), 'cloud')
})

test('云端不可用 → local', () => {
  assert.equal(offline([{ role: 'user', content: '这段代码一直报错，帮我分析一下为什么' }]), 'local')
})

test('刚用过工具时，追问「总结」留在本地', () => {
  const fresh = createRoute({ force: 'auto', cloudReady: () => true, hasRecent: () => true })
  assert.equal(fresh([{ role: 'user', content: '300字总结' }]), 'local')
})

test('没有最近工具结果时，「总结」仍走云端', () => {
  const stale = createRoute({ force: 'auto', cloudReady: () => true, hasRecent: () => false })
  assert.equal(stale([{ role: 'user', content: '300字总结' }]), 'cloud')
})

test('有最近工具结果也不影响新的技术问题', () => {
  const fresh = createRoute({ force: 'auto', cloudReady: () => true, hasRecent: () => true })
  assert.equal(fresh([{ role: 'user', content: '这段代码一直报错，帮我分析一下为什么' }]), 'cloud')
})

test('FORCE 覆盖', () => {
  const forced = createRoute({ force: 'cloud', cloudReady: () => true })
  assert.equal(forced([{ role: 'user', content: '在吗' }]), 'cloud')
})
