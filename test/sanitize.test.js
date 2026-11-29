'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { sanitizeReply } = require('../text')

test('剥掉 <set_mood> 伪工具标签', () => {
  assert.equal(sanitizeReply('<set_mood>30</set_mood>好啦'), '好啦')
})

test('剥掉 <tool_call> 标签', () => {
  assert.equal(sanitizeReply('<tool_call>ls</tool_call>嗯'), '嗯')
})

test('落单的开闭标签也清理', () => {
  assert.equal(sanitizeReply('<mood> 好 </mood>'), '')
})

test('剥掉 ——凛世 落款', () => {
  assert.equal(sanitizeReply('在呢\n\n——凛世'), '在呢')
})

test('情绪括号说明整行删掉', () => {
  assert.equal(sanitizeReply('（情绪设为 30：安静，温和）\n在呢'), '在呢')
  assert.equal(sanitizeReply('（设定：温柔）'), '')
})

test('DeepSeek DSML 标记截断', () => {
  assert.equal(sanitizeReply('说点别的<｜｜DSML｜｜ invoke name="bash">'), '说点别的')
})

test('连续空行压成一行', () => {
  assert.equal(sanitizeReply('正常\n\n\n说话'), '正常\n\n说话')
})
