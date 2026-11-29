'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ROOT = path.resolve(__dirname, '..')
const VALID_LOG = '## fixture\n\n' + ['思路', '过程', '验证', '回滚', '坑'].map((field) => `**${field}**\n\nfixture content 1\n`).join('\n')
function summary(format = 'spec', overrides = {}) {
  const counts = { tests: 2, suites: 0, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0, ...overrides }
  return Object.entries(counts).map(([key, value]) => `${format === 'tap' ? '#' : 'ℹ'} ${key} ${value}`).join('\n') + '\n'
}

// Load real source only. No real scorer/npm, git, config, models or private files.
function fixture(options = {}) {
  const calls = []
  const entries = { 'code.js': '', 'docs/CHANGELOG.md': VALID_LOG, ...(options.entries || {}) }
  const rel = (file) => path.relative(ROOT, file).replace(/\\/g, '/')
  const fakeFs = {
    existsSync(file) { return entries[rel(file)] !== undefined && entries[rel(file)] !== null },
    statSync(file) {
      const value = entries[rel(file)]
      if (value === undefined || value === null) throw new Error('ENOENT fixture')
      return { isFile: () => typeof value === 'string', isDirectory: () => Array.isArray(value), isSymbolicLink: () => false }
    },
    lstatSync(file) { return fakeFs.statSync(file) },
    readdirSync(file) { return entries[rel(file)] },
    readFileSync(file) {
      if (options.readError) throw new Error('fixture unreadable')
      const value = entries[rel(file)]
      if (typeof value !== 'string') throw new Error('ENOENT fixture')
      return value
    },
  }
  const fakeSpawn = (command, args) => {
    calls.push({ command, args: [...args] })
    if (command === 'git') {
      if (options.gitThrow) throw new Error('fixture git threw')
      return { status: options.gitCode === undefined ? 0 : options.gitCode, stdout: options.status === undefined ? ' M code.js\0 M docs/CHANGELOG.md\0' : options.status, stderr: options.gitCode ? 'fatal: fixture git failed' : '', error: options.gitError }
    }
    if (command === 'node' && args[0] === '--check') return { status: options.syntaxCode || 0, stdout: '', stderr: options.syntaxCode ? 'SyntaxError: fixture' : '' }
    if (command === 'npm' && args[0] === 'test') return { status: options.testsCode || 0, stdout: options.output === undefined ? summary() : options.output, stderr: '' }
    throw new Error(`unexpected subprocess ${command}`)
  }
  const modules = { child_process: { spawnSync: fakeSpawn }, fs: fakeFs, path, './check-changelog': require('../scripts/check-changelog') }
  const sandbox = { module: { exports: {} }, __dirname: path.join(ROOT, 'scripts'), process: { platform: 'linux', env: {} }, require(name) { assert.ok(Object.hasOwn(modules, name), name); return modules[name] } }
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'scripts/score-patch.js'), 'utf8'), sandbox, { timeout: 1000 })
  return { ...sandbox.module.exports, calls }
}
function changelogFixture(options = {}) {
  const calls = [], messages = []
  let exitCode = 0
  const stop = new Error('fixture process.exit')
  const fakeExec = (command) => {
    calls.push(command)
    if (options.gitError) throw new Error('fixture git failed')
    if (/git (show|diff).*--name-only/.test(command)) return options.files === undefined ? 'code.js\0docs/CHANGELOG.md\0' : options.files
    if (/git show .*docs\/CHANGELOG\.md/.test(command)) return options.log === undefined ? VALID_LOG : options.log
    throw new Error(`unexpected exec: ${command}`)
  }
  const modules = { 'node:child_process': { execSync: fakeExec }, 'node:path': path }
  const sandbox = {
    module: { exports: {} }, __dirname: path.join(ROOT, 'scripts'),
    process: { argv: ['node', 'scripts/check-changelog.js', ...(options.args || [])], exit(code) { exitCode = code; throw stop } },
    console: { log(...args) { messages.push(args.join(' ')) }, error(...args) { messages.push(args.join(' ')) } },
    require(name) { assert.ok(Object.hasOwn(modules, name), name); return modules[name] },
  }
  try { vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'scripts/check-changelog.js'), 'utf8'), sandbox, { timeout: 1000 }); if (sandbox.module.exports.main) sandbox.module.exports.main() } catch (error) { if (error !== stop) throw error }
  return { exitCode, calls, output: messages.join('\n') }
}

for (const overrides of [{ gitCode: 128 }, { gitCode: null }, { gitThrow: true }, { gitError: new Error('spawn ENOENT') }]) {
  test(`Git failure cannot become an empty successful patch: ${Object.keys(overrides)[0]}`, () => {
    const scorer = fixture({ ...overrides, status: '' })
    const result = scorer.score({ files: [], changelogChanged: true })
    assert.equal(result.pass, false)
    assert.equal(result.checks.find((check) => check.name === 'git').pass, false)
    assert.equal(scorer.calls.filter((call) => call.command === 'npm').length, 0)
  })
}
test('changedJsFiles reports Git failure rather than silently returning []', () => {
  assert.throws(() => fixture({ gitCode: 128 }).changedJsFiles(), /git/i)
})
test('deleted and non-JS paths still require a worktree changelog', () => {
  for (const file of ['deleted.js', 'deploy.ps1', 'config.yaml']) {
    const scorer = fixture({ status: ` D ${file}\0`, entries: { [file]: null } })
    const result = scorer.score()
    assert.equal(result.pass, false, file)
    assert.ok(result.files.includes(file), file)
    assert.equal(result.checks.find((check) => check.name === 'worktree-changelog').required, true)
    assert.equal(scorer.calls.filter((call) => call.command === 'node').length, 0)
  }
})
test('rename tracks both paths and never syntax-checks the removed source', () => {
  const scorer = fixture({ status: 'R  docs/renamed.md\0old.js\0', entries: { 'old.js': null, 'docs/renamed.md': 'text' } })
  const result = scorer.score()
  assert.ok(result.files.includes('old.js'))
  assert.ok(result.files.includes('docs/renamed.md'))
  assert.equal(result.pass, false)
  assert.equal(scorer.calls.filter((call) => call.command === 'node').length, 0)
})
test('NUL porcelain retains Unicode, spaces and arrow characters; untracked dirs recurse', () => {
  const filename = '新 code -> next.js'
  const scorer = fixture({ status: `?? nested/\0 M ${filename}\0 M docs/CHANGELOG.md\0`, entries: { nested: ['deep', 'run.ps1'], 'nested/deep': ['child.js'], 'nested/deep/child.js': '', 'nested/run.ps1': '', [filename]: '' } })
  const result = scorer.score()
  assert.equal(result.pass, true)
  assert.ok(result.files.includes('nested/run.ps1'))
  assert.ok(result.files.includes('nested/deep/child.js'))
  assert.deepEqual(scorer.calls.filter((call) => call.command === 'node').map((call) => call.args[1]).sort(), [filename, 'nested/deep/child.js'].sort())
  const gitCall = scorer.calls.find((call) => call.command === 'git')
  assert.ok(gitCall.args.includes('-z'))
  assert.ok(gitCall.args.includes('--untracked-files=all'))
})
test('opts.files adds targets but cannot hide actual worktree code changes', () => {
  const result = fixture({ status: ' D deleted.ps1\0' }).score({ files: [], changelogChanged: true })
  assert.equal(result.pass, false)
  assert.ok(result.files.includes('deleted.ps1'))
})
test('syntax checks only existing JS files, not directories, deleted files or other extensions', () => {
  const scorer = fixture({ entries: { dir: [], 'gone.js': null, 'deploy.ps1': '', 'UPPER.JS': '' } })
  const result = scorer.checkSyntax(['code.js', 'gone.js', 'deploy.ps1', 'dir', 'UPPER.JS'])
  assert.equal(result.pass, true)
  assert.equal(result.checked, 2)
  assert.deepEqual(scorer.calls.map((call) => call.args[1]), ['code.js', 'UPPER.JS'])
})
for (const format of ['spec', 'tap']) {
  test(`${format}: complete, nonzero, compatible counts pass`, () => assert.equal(fixture({ output: summary(format) }).checkTests().pass, true))
  for (const [name, output] of [
    ['empty', ''], ['exit-only', 'all good\n'], ['zero tests', summary(format, { tests: 0, pass: 0 })],
    ['failure', summary(format, { pass: 1, fail: 1 })], ['cancelled', summary(format, { pass: 1, cancelled: 1 })],
    ['skipped', summary(format, { pass: 1, skipped: 1 })], ['todo', summary(format, { pass: 1, todo: 1 })],
    ['incompatible', summary(format, { pass: 1 })], ['missing count', summary(format).replace(/^.* cancelled 0\n/m, '')],
    ['negative', summary(format, { pass: -1 })], ['unsafe integer', summary(format, { tests: '9007199254740993', pass: '9007199254740993' })],
    ['duplicate contradictory', summary(format) + summary(format, { tests: 9, pass: 9 })],
    ['failure body contradicts totals', (format === 'tap' ? 'not ok 1 - failed fixture\n' : '✖ failed fixture (1ms)\n') + summary(format)],
  ]) test(`${format}: exit 0 is insufficient with ${name}`, () => assert.equal(fixture({ output }).checkTests().pass, false))
}
test('TAP nested failure captures assertion evidence, not only the top-level name', () => {
  const result = fixture({ testsCode: 1, output: '    not ok 1 - nested fixture\n      ---\n      error: expected true\n      actual: false\n      expected: true\n      ...\n' + summary('tap', { pass: 1, fail: 1 }) }).checkTests()
  assert.equal(result.pass, false)
  assert.ok(result.failures.some((failure) => failure.name === 'nested fixture' && failure.detail.length > 0))
})
test('nonzero subprocess exit rejects otherwise valid counts', () => assert.equal(fixture({ testsCode: 1 }).checkTests().pass, false))
for (const message of ['[changelog] 没有改动，跳过', '[changelog] 只改了文档/运行时产物，不需要记日志']) {
  test(`successful exempt changelog result is accepted: ${message}`, () => assert.equal(fixture({ output: summary() + message }).checkTests().pass, true))
}
test('a changelog failure cannot be masked by a separate OK line', () => assert.equal(fixture({ output: summary() + '[changelog] OK\n[changelog] Git failed\n' }).checkTests().pass, false))
test('spec repeated failure preserves the copy with assertion detail', () => {
  const output = '✖ fixture name (1ms)\n' + summary('spec', { pass: 1, fail: 1 }) + '\n✖ fixture name (1ms)\n  AssertionError [ERR_ASSERTION]: Expected true\n  actual: false\n  expected: true\n'
  const failures = fixture({ testsCode: 1, output }).checkTests().failures
  assert.equal(failures.length, 1)
  assert.ok(failures[0].detail.length > 0)
})
for (const [name, log] of [
  ['labels only', '## fixture\n**思路**\n**过程**\n**验证**\n**回滚**\n**坑**\n'],
  ['whitespace only', VALID_LOG.replace('fixture content 1', '  \n\t')],
  ['punctuation only', VALID_LOG.replace('fixture content 1', '--- ... **')],
  ['one missing field', VALID_LOG.replace('**坑**\n\nfixture content 1\n', '')],
  ['old complete entry cannot fill new empty entry', '## latest\n**思路**\n\n## old\n' + VALID_LOG],
]) {
  test(`worktree changelog rejects ${name}`, () => {
    const result = fixture({ entries: { 'docs/CHANGELOG.md': log } }).score()
    assert.equal(result.pass, false)
    assert.equal(result.checks.find((check) => check.name === 'worktree-changelog').ok, false)
  })
  test(`check-changelog rejects ${name}`, () => assert.equal(changelogFixture({ log }).exitCode, 1))
}
test('unreadable worktree changelog fails closed', () => assert.equal(fixture({ readError: true }).score().pass, false))
test('a directory named with .js suffix is not passed to node --check', () => {
  const scorer = fixture({ entries: { 'bad.js': [] } })
  const result = scorer.checkSyntax(['code.js', 'bad.js'])
  assert.equal(result.checked, 1)
  assert.equal(result.pass, true)
})
for (const [name, log] of [
  ['current bold block fields', VALID_LOG],
  ['CRLF blocks', VALID_LOG.replace(/\n/g, '\r\n')],
  ['historical bold inline fields', '## fixture\n' + ['思路', '过程', '验证', '回滚', '坑'].map((field) => `**${field}**　historical fixture 1\n`).join('\n')],
  ['plain colon fields', '## fixture\n' + ['思路', '过程', '验证', '回滚', '坑'].map((field) => `${field}：fixture 1\n`).join('\n')],
]) test(`changelog format compatibility: ${name}`, () => {
  assert.equal(changelogFixture({ log }).exitCode, 0)
  assert.equal(fixture({ entries: { 'docs/CHANGELOG.md': log } }).score().pass, true)
})
for (const args of [[], ['--staged']]) {
  test(`check-changelog reads matching Git revision and validates content: ${args.join(' ') || 'commit'}`, () => {
    const result = changelogFixture({ args })
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /\[changelog\] OK/)
    assert.ok(result.calls.some((command) => args.length ? /git show :docs\/CHANGELOG\.md/.test(command) : /git show HEAD:docs\/CHANGELOG\.md/.test(command)))
  })
  test(`check-changelog Git failure is not no-changes: ${args.join(' ') || 'commit'}`, () => assert.equal(changelogFixture({ args, gitError: true }).exitCode, 1))
}
test('check-changelog explicit --soft remains warning-only on Git failure', () => {
  const result = changelogFixture({ args: ['--soft'], gitError: true })
  assert.equal(result.exitCode, 0)
  assert.doesNotMatch(result.output, /\[changelog\] OK/)
  assert.match(result.output, /git/i)
})
test('check-changelog handles code deletion/rename source via --no-renames and NUL paths', () => {
  const result = changelogFixture({ files: 'old.js\0docs/renamed.md\0' })
  assert.equal(result.exitCode, 1)
  assert.ok(result.calls[0].includes('--no-renames'))
  assert.ok(result.calls[0].includes('-z'))
})
test('check-changelog docs-only and empty valid Git result remain exempt', () => {
  assert.equal(changelogFixture({ files: 'docs/readme.md\0' }).exitCode, 0)
  assert.equal(changelogFixture({ files: '' }).exitCode, 0)
})