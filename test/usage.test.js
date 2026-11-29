'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// 用量测试不要写生产 shared/usage.jsonl。
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rinze-usage-'))
process.env.RINZE_SHARED = path.join(TMP, 'shared')

test.after(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (_) {}
})

// —— 用量记账（usage.js）——

test('记一笔云端调用，按命中/未命中分开算钱', () => {
  const u = require('../usage')
  const line = u.record({
    provider: 'cloud', model: 'deepseek-flash', route: 'test',
    usage: { prompt_tokens: 10000, prompt_cache_hit_tokens: 8000, completion_tokens: 500 },
  })
  assert.ok(line, '应该返回记录')
  // (2000 miss/1e6*0.15 + 8000 hit/1e6*0.003 + 500/1e6*0.6) * 7.1
  const expect = ((2000 / 1e6) * 0.15 + (8000 / 1e6) * 0.003 + (500 / 1e6) * 0.6) * 7.1
  // 存的时候保留 6 位小数（钱的精度到 0.000001 元够了），所以按那个粒度比
  assert.ok(Math.abs(line.cost - expect) < 1e-6, `成本算错：${line.cost} vs ${expect}`)
  assert.equal(line.prompt, 10000)
  assert.equal(line.hit, 8000)
})

test('本地调用不计钱', () => {
  const u = require('../usage')
  const line = u.record({
    provider: 'local', model: 'Qwen3-VL-4B', route: 'test',
    usage: { prompt_tokens: 5000, completion_tokens: 300 },
  })
  assert.equal(line.cost, 0)
})

test('summarize 能按天/后端/来源分组', () => {
  const u = require('../usage')
  const s = u.summarize()
  assert.ok(s.calls > 0, '应该有记录')
  assert.ok('cloud' in s.byProvider || 'local' in s.byProvider, '按后端分组')
  assert.ok(Object.keys(s.byDay).length > 0, '按天分组')
  assert.ok(s.cost >= 0, '花费不能是负的')
})
