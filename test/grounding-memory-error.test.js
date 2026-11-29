'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const source = fs.readFileSync(path.join(__dirname, '..', 'brain', 'index.js'), 'utf8')
const start = source.indexOf('async function groundInFacts(content, evidence) {')
const end = source.indexOf('\n// 上下文预算控制', start)
test('groundInFacts：证据核对异常时返回原文且不重新读取记忆', async () => {
  assert.ok(start >= 0 && end > start)
  let calls = 0
  const evidence = Object.freeze({ ground: '既有证据', userText: '本轮用户' })
  const context = vm.createContext({ senseEvidence(text, actual) {
    calls++
    assert.equal(text, '您提到37。')
    assert.equal(actual, evidence)
    throw new Error('sensor unavailable')
  } })
  vm.runInContext(source.slice(start, end) + '\nthis.check = groundInFacts', context)
  assert.equal(await context.check('您提到37。', evidence), '您提到37。')
  assert.equal(calls, 1)
})
