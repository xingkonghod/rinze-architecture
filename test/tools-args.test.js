'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { TOOL_DEFS, runTool } = require('../tools')

test('schema 的 required 都是 properties 里有的键', () => {
  for (const def of TOOL_DEFS) {
    const f = def.function
    const keys = Object.keys(f.parameters?.properties || {})
    for (const r of f.parameters?.required || []) {
      assert.ok(keys.includes(r), def.function.name + ' 的 required "' + r + '" 不在 properties 里')
    }
  }
})

test('每个工具定义都有 runTool 的 case', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'tools.js'), 'utf8')
  const cases = new Set([...src.matchAll(/case '([^']+)':/g)].map((m) => m[1]))
  for (const def of TOOL_DEFS) {
    assert.ok(cases.has(def.function.name), def.function.name + ' 没有对应的 case')
  }
})

test('find_file 能按名字找到文件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rinze-find-'))
  fs.writeFileSync(path.join(dir, '入党申请书.txt'), 'x')
  const ctx = { cfg: { allowRoots: [dir] }, confirm: async () => false }
  const out = await runTool('find_file', { query: '入党', path: dir }, ctx)
  assert.ok(out.includes('入党申请书.txt'), out)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('工具传空参数要优雅拒绝，不能抛 TypeError', async () => {
  const ctx = { cfg: {}, confirm: async () => false }
  for (const name of ['list_dir', 'read_file', 'write_file', 'run_shell', 'leave_note', 'read_errors', 'remind_in']) {
    let out
    try {
      out = await runTool(name, {}, ctx)
    } catch (e) {
      assert.equal(typeof e?.message, 'string', name + ' 抛出的错误没有可读信息')
      assert.ok(e.message.length > 0, name + ' 错误信息为空')
      continue
    }
    assert.equal(typeof out, 'string', name + ' 返回值应该是字符串')
    assert.ok(out.length > 0, name + ' 返回空串')
  }
})
