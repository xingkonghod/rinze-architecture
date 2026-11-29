'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { worktreeChangelogStatus } = require('../scripts/score-patch')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// Never invoke the real score() from node --test: it starts npm test again.
// Execute the real scorer source with fake subprocess results instead.
function scoreFixture({ syntaxCode = 0, testsCode = 0 } = {}) {
  const calls = []
  const fakeSpawn = (command, args) => {
    calls.push({ command, args })
    if (command === 'node' && args[0] === '--check') return { status: syntaxCode, stdout: '', stderr: syntaxCode ? 'SyntaxError: fixture' : '' }
    if (command === 'npm' && args[0] === 'test') return {
      status: testsCode,
      stdout: `\u2139 tests 1\n\u2139 pass ${testsCode ? 0 : 1}\n\u2139 fail ${testsCode ? 1 : 0}\n\u2139 cancelled 0\n\u2139 skipped 0\n\u2139 todo 0\n[changelog] OK\n`, stderr: '',
    }
    if (command === 'git' && args[0] === 'status') return { status: 0, stdout: ' M brain/index.js\0 M docs/CHANGELOG.md\0', stderr: '' }
    throw new Error(`unexpected subprocess: ${command} ${args.join(' ')}`)
  }
  const modules = {
    child_process: { spawnSync: fakeSpawn }, path,
    './check-changelog': require('../scripts/check-changelog'),
    fs: {
      existsSync: () => true,
      statSync: () => ({ isFile: () => true }),
      lstatSync: () => ({ isDirectory: () => false }),
      readFileSync: () => '## fixture\n' + ['思路', '过程', '验证', '回滚', '坑'].map((field) => `**${field}**\n\nfixture content 1\n`).join('\n'),
    },
  }
  const sandbox = {
    module: { exports: {} }, __dirname: path.resolve(__dirname, '../scripts'),
    process: { platform: process.platform, env: {} },
    require(name) { assert.ok(Object.hasOwn(modules, name), `unexpected import: ${name}`); return modules[name] },
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../scripts/score-patch.js'), 'utf8'), sandbox, { timeout: 1000 })
  return { score: sandbox.module.exports.score, calls }
}

test('判分器：本轮改代码但未改 CHANGELOG 必须失败', () => {
  const result = worktreeChangelogStatus(['brain/index.js'], false)
  assert.equal(result.ok, false)
  assert.equal(result.required, true)
})

test('判分器：本轮同时改代码和 CHANGELOG 才通过日志门', () => {
  const result = worktreeChangelogStatus(['brain/index.js'], true)
  assert.equal(result.ok, true)
})

test('判分器：本轮只改测试或文档不强制日志', () => {
  const result = worktreeChangelogStatus(['test/score-patch-changelog.test.js'], false)
  assert.equal(result.required, false)
  assert.equal(result.ok, true)
})

test('判分器总结果：代码改动缺 CHANGELOG 时不能通过', () => {
  const { score, calls } = scoreFixture()
  const result = score({ files: ['brain/index.js'], changelogChanged: false })
  assert.equal(result.pass, false)
  assert.equal(result.checks.find((c) => c.name === 'tests').pass, true)
  assert.equal(result.checks.find((c) => c.name === 'worktree-changelog').ok, false)
  assert.equal(calls.filter((c) => c.command === 'npm').length, 1)
})

test('判分器总结果：语法、测试、日志都通过才能为 true', () => {
  const { score } = scoreFixture()
  const result = score({ files: ['brain/index.js'], changelogChanged: true })
  assert.equal(result.pass, true)
  assert.ok(result.checks.every((c) => c.pass))
})

test('判分器总结果：测试失败不能被日志通过掩盖', () => {
  const { score } = scoreFixture({ testsCode: 1 })
  const result = score({ files: ['brain/index.js'], changelogChanged: true })
  assert.equal(result.pass, false)
  assert.equal(result.checks.find((c) => c.name === 'tests').pass, false)
})

test('判分器总结果：语法失败不启动完整测试', () => {
  const { score, calls } = scoreFixture({ syntaxCode: 1 })
  const result = score({ files: ['brain/index.js'], changelogChanged: true })
  assert.equal(result.pass, false)
  assert.equal(calls.filter((c) => c.command === 'npm').length, 0)
})

