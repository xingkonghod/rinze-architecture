'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { normalizeMessage, cleanUserText, isTask } = require('../text')

test('数组 content 拍平成字符串', () => {
  const out = normalizeMessage({ role: 'user', content: [{ type: 'text', text: '你好' }, { type: 'text', text: '在吗' }] })
  assert.equal(out.content, '你好\n在吗')
})

test('图片抽到 images 并去掉 data: 前缀', () => {
  const out = normalizeMessage({ role: 'user', content: [{ type: 'text', text: '看这个' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] })
  assert.equal(out.content, '看这个')
  assert.deepEqual(out.images, ['AAAA'])
})

test('非数组非字符串 content 转字符串', () => {
  const out = normalizeMessage({ role: 'user', content: 123 })
  assert.equal(out.content, '123')
})

test('字符串 content 原样返回', () => {
  const m = { role: 'user', content: '你好' }
  assert.equal(normalizeMessage(m), m)
})

test('[Context] 之后的内容剥掉，时间戳前缀也剥掉', () => {
  const out = cleanUserText('[2026-10-26 12:23] 凛世，帮我在浏览器里输入哔哩哔哩\n[Context]\n- system:airi-runtime-prompt: 流式控制 token')
  assert.equal(out, '凛世，帮我在浏览器里输入哔哩哔哩')
})

test('流式控制 token 剥掉', () => {
  assert.equal(cleanUserText('<|abc payload|>你好'), '你好')
})

test('任务意图识别', () => {
  assert.equal(isTask('300字总结'), true)
  assert.equal(isTask('用一句话告诉我这是什么'), true)
  assert.equal(isTask('在吗'), false)
  assert.equal(isTask('今天有点累'), false)
})
