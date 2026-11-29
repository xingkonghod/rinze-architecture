'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

test('config.json 的实测值', () => {
  const c = require('../config').load()
  assert.equal(c.port, 11500)
  assert.equal(c.route, 'auto')
  assert.equal(c.keepAlive, '5m')
  assert.equal(c.model, 'Qwen3-VL-4B-Q4_K_M')
  assert.equal(c.visionModel, 'Qwen3-VL-4B-Q4_K_M')
  assert.equal(c.numCtx, 6144)
  assert.equal(c.numGpu, 24)
  assert.equal(c.cloudModel, 'deepseek-flash')
  assert.equal(c.eyeInterval, 15000)
  assert.equal(c.ttsProxyPort, 8089)
  assert.equal(c.ttsUpstream, 'http://127.0.0.1:8088')
})

test('环境变量覆盖 config.json', () => {
  delete require.cache[require.resolve('../config')]
  process.env.RINZE_NUM_CTX = '2048'
  process.env.RINZE_MODEL = 'test-model'
  const c = require('../config').load()
  assert.equal(c.numCtx, 2048)
  assert.equal(c.model, 'test-model')
  delete process.env.RINZE_NUM_CTX
  delete process.env.RINZE_MODEL
  delete require.cache[require.resolve('../config')]
})

test('没有 config.json 时用内置缺省值', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rinze-cfg-'))
  fs.copyFileSync(path.join(__dirname, '..', 'config.js'), path.join(tmp, 'config.js'))
  const r = spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify(require("./config.js").load()))'], { cwd: tmp, encoding: 'utf8' })
  assert.equal(r.status, 0, '子进程失败: ' + (r.stderr || ''))
  const c = JSON.parse(r.stdout)
  assert.equal(c.port, 11500)
  assert.equal(c.numCtx, 4096)
  assert.equal(c.model, 'Qwen3-VL-4B-Q4_K_M')
  assert.equal(c.cloudModel, 'deepseek-flash')
  fs.rmSync(tmp, { recursive: true, force: true })
})
