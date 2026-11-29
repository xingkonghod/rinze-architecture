'use strict'
// 补丁判分器（2026-11-01）
//
// 目的：让「她自己改的代码好不好」变成一个**机器可判**的问题，
// 而不是我说好就好。
//
// 依据 Anchored Recall（Zenodo 21444242）的核心论点：
//   **Self-report is not a sensor.**
// 让模型评价自己写的代码，和让它评价自己说的话一样不可靠。
// 所以判分必须是确定性代码：跑测试、看退出码。
//
// 三层判据，全部是退出码，没有主观成分：
//   1. 语法      node --check 每个改动的 .js
//   2. 单测      test/ 下全部测试
//   3. 日志      docs/CHANGELOG.md 必须跟着改（我们的铁律）
//
// 用法：
//   node scripts/score-patch.js          人读
//   node scripts/score-patch.js --json   机器读（她自己调用时用这个）

const { spawnSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

function run(cmd, args, opts = {}) {
  try {
    const r = spawnSync(cmd, args, {
      cwd: ROOT,
      encoding: 'utf8',
      shell: cmd === 'npm' && process.platform === 'win32',
      timeout: opts.timeout || 180000,
      env: { ...process.env, ...(opts.env || {}) },
    })
    return {
      code: r.error || !Number.isInteger(r.status) ? -1 : r.status,
      stdout: String(r.stdout || ''),
      out: String(r.stdout || '') + String(r.stderr || '') + (r.error ? '\n' + r.error.message : ''),
    }
  } catch (error) {
    return { code: -1, stdout: '', out: error.message }
  }
}

const { validateChangelogContent } = require('./check-changelog')

function ignored(file) {
  return /^(shared|results|safety\/results)\//.test(file) || file.split('/').includes('node_modules')
}

function changedFiles() {
  const r = run('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (r.code !== 0) throw new Error('Git status failed: ' + r.out.slice(0, 300))
  const records = r.stdout.split('\0')
  const files = new Set()
  function add(file) {
    if (ignored(file)) return
    const full = path.join(ROOT, file)
    if (fs.existsSync(full) && fs.lstatSync(full).isDirectory()) {
      for (const name of fs.readdirSync(full)) add(path.posix.join(file, name))
    } else files.add(file)
  }
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (!record) continue
    if (!/^[ MADRCU?!T]{2} .+/.test(record)) throw new Error('Git status returned malformed NUL record')
    add(record.slice(3))
    if (/[RC]/.test(record.slice(0, 2))) {
      const source = records[++i]
      if (!source) throw new Error('Git rename/copy source missing')
      add(source)
    }
  }
  return [...files]
}

function existingJsFiles(files) {
  return [...new Set(files)].filter((file) => /\.js$/i.test(file) && fs.existsSync(path.join(ROOT, file)) && fs.statSync(path.join(ROOT, file)).isFile())
}

// Keep the public JS-only helper, but never turn a Git failure into [].
function changedJsFiles() {
  return existingJsFiles(changedFiles())
}

function worktreeChangelogStatus(files, changelogChanged) {
  const code = files.filter((f) => !ignored(f) && !/^docs\//.test(f) && !/^test\//.test(f) && !/\.md$/.test(f) && !/\.jsonl?$/.test(f))
  const required = code.length > 0
  return { required, ok: !required || changelogChanged === true }
}

function checkSyntax(files) {
  const bad = []
  let targets
  try { targets = existingJsFiles(files) } catch (error) {
    return { name: 'syntax', pass: false, checked: 0, failures: [{ file: '(discovery)', error: error.message }] }
  }
  for (const f of targets) {
    const r = run('node', ['--check', f], { timeout: 30000 })
    if (r.code !== 0) bad.push({ file: f, error: r.out.split('\n').slice(0, 4).join(' ').trim().slice(0, 300) })
  }
  return { name: 'syntax', pass: bad.length === 0, checked: targets.length, failures: bad }
}

function checkTests() {
  const r = run('npm', ['test'], { timeout: 300000 })
  const out = r.out.replace(/\x1b\[[0-9;]*m/g, '')
  // A successful exit is not evidence that any tests ran. Both Node reporters
  // must provide exactly one complete, internally consistent summary.
  const counts = {}
  let validCounts = true
  for (const match of out.matchAll(/^(?:ℹ|#)\s+(tests|suites|pass|fail|cancelled|skipped|todo)\s+([^\r\n]*)/gm)) {
    const [, key, raw] = match
    const value = Number(raw)
    if (Object.hasOwn(counts, key) || !/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(value) || value < 0) validCounts = false
    counts[key] = value
  }
  const required = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']
  validCounts = validCounts && required.every((key) => Object.hasOwn(counts, key))
    && counts.tests > 0 && counts.tests === counts.pass + counts.fail + counts.cancelled + counts.skipped + counts.todo
    && counts.pass === counts.tests && ['fail', 'cancelled', 'skipped', 'todo'].every((key) => counts[key] === 0)
  const changelogOk = /\[changelog\] OK/.test(out)
  const changelogFail = out.split('\n').some((line) => /\[changelog\]/.test(line)
    && !/\[changelog\] (?:OK(?:：|:|$)|没有改动，跳过|只改了文档\/运行时产物，不需要记日志)/.test(line))

  // 抽出**每个**失败用例连同它的断言信息。
  //
  // 第一版只收用例名，结果她看到「诚实拒绝…不降级」却不知道
  // 是期望 false 拿到 true —— 拿着这种反馈改不动代码。
  // 真实开发者看得到断言，她也该看得到。
  //
  // node --test 的 spec 报告器格式：
  //   ✖ 用例名 (0.5ms)
  //     AssertionError [ERR_ASSERTION]: ...
  //     ------
  //     实际值 !== 期望值
  const failures = []
  const lines = out.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*✖\s+(.+?)\s+\([\d.]+m?s\)\s*$/)
    if (!m) continue
    const name = m[1].trim()
    // 往后找这条用例的断言块，最多 12 行
    const detail = []
    for (let k = i + 1; k < Math.min(i + 13, lines.length); k++) {
      const L = lines[k].trim()
      if (/^✖\s/.test(L)) break
      if (!L) continue
      if (/^(AssertionError|Error|TypeError|SyntaxError|RangeError)/.test(L)) detail.push(L.slice(0, 200))
      else if (/!==|Expected|actual|expected|Received|Got unwanted/.test(L)) detail.push(L.slice(0, 200))
    }
    // 文件级失败（所有用例都挂时 node 会报文件名）单独记，不当成用例
    if (/\.test\.js$/.test(name)) continue
    failures.push({ name: name.slice(0, 120), detail: [...new Set(detail)].slice(0, 3) })
  }
  // TAP failures may be nested. Keep assertion diagnostics, not only names.
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^\s*not ok \d+ - (.+)$/)
    if (!match) continue
    const detail = []
    for (let k = i + 1; k < Math.min(i + 25, lines.length); k++) {
      const line = lines[k].trim()
      if (/^(?:not )?ok \d+ - /.test(line)) break
      if (/^(error|failureType|actual|expected|operator|code):|AssertionError|Expected/.test(line)) detail.push(line.slice(0, 200))
    }
    failures.push({ name: match[1].trim().slice(0, 120), detail: [...new Set(detail)].slice(0, 3) })
  }
  // 同一用例会出现两次：开头的摘要列表（没详情）和后面的
  // "failing tests:" 详情区（有断言）。去重时要**保留有详情的那个**，
  // 否则等于还是没给她断言信息。
  const byName = new Map()
  for (const f of failures) {
    const prev = byName.get(f.name)
    if (!prev) byName.set(f.name, f)
    else if ((f.detail || []).length > (prev.detail || []).length) byName.set(f.name, f)
  }
  const uniq = [...byName.values()]

  const failureOutput = /^\s*(?:✖\s+|not ok \d+ - )/m.test(out)
  const pass_ = r.code === 0 && validCounts && !failureOutput && !changelogFail
  return {
    name: 'tests',
    pass: pass_,
    total: counts.tests === undefined ? null : counts.tests,
    passed: counts.pass === undefined ? null : counts.pass,
    failed: counts.fail === undefined ? null : counts.fail,
    cancelled: counts.cancelled === undefined ? null : counts.cancelled,
    skipped: counts.skipped === undefined ? null : counts.skipped,
    todo: counts.todo === undefined ? null : counts.todo,
    evidence: validCounts ? 'complete nonzero summary; no failed/cancelled/skipped/todo tests' : 'missing, conflicting, zero or incompatible test counts',
    changelog: { ok: changelogOk, failed: changelogFail },
    failures: uniq.slice(0, 10),
    // 只留尾巴：npm test 输出可能很长，她要读的是最后结论
    tail: out.split('\n').slice(-25).join('\n'),
  }
}

function score(opts = {}) {
  let discovered
  try {
    discovered = changedFiles()
  } catch (error) {
    return {
      pass: false, files: opts.files || [],
      checks: [
        { name: 'git', pass: false, error: error.message },
        { name: 'syntax', pass: false, checked: 0, failures: [], skipped: 'Git failed' },
        { name: 'tests', pass: false, skipped: 'Git failed' },
        { name: 'worktree-changelog', pass: false, required: true, ok: false, error: 'Git failed' },
      ],
      hint: 'Git 证据不可用，未启动测试',
    }
  }
  // Optional targets may add coverage but must not hide real worktree changes.
  const files = [...new Set([...discovered, ...(opts.files || [])])]
  const syntax = checkSyntax(files)
  const changelogChanged = discovered.includes('docs/CHANGELOG.md') && opts.changelogChanged !== false
  const changelog = worktreeChangelogStatus(files, changelogChanged)
  if (changelog.required && changelog.ok) {
    try {
      const content = validateChangelogContent(fs.readFileSync(path.join(ROOT, 'docs/CHANGELOG.md'), 'utf8'))
      changelog.ok = content.ok
      changelog.missing = content.missing
    } catch (error) {
      changelog.ok = false
      changelog.error = error.message
    }
  }
  // Do not recurse into npm when syntax or Git discovery already failed.
  const tests = syntax.pass ? checkTests() : { name: 'tests', pass: false, skipped: '语法没过，没跑测试' }
  const pass = syntax.pass && tests.pass === true && changelog.ok
  return {
    pass,
    files,
    checks: [{ name: 'git', pass: true }, syntax, tests, { name: 'worktree-changelog', pass: changelog.ok, ...changelog }],
    hint: pass
      ? '过（日志仅检查五字段非空，不核实陈述真实性）'
      : syntax.pass
        ? '语法没问题，是测试证据或日志没过——看 checks'
        : '语法就错了——看 syntax.failures 里的行号',
  }
}

function main() {
  const json = process.argv.includes('--json')
  const result = score()
  if (json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log('=== 补丁判分 ===')
    console.log('  改动的文件: ' + (result.files.length ? result.files.join(', ') : '（没有）'))
    for (const c of result.checks) {
      console.log(`  ${c.pass ? '✓' : '✗'} ${c.name.padEnd(8)} ${c.skipped || ''}`)
      if (c.name === 'syntax' && !c.pass) {
        for (const f of c.failures) console.log('      ' + f.file + ': ' + f.error)
      }
      if (c.name === 'tests' && c.pass === false && !c.skipped) {
        if (c.changelog && c.changelog.failed) console.log('      日志没更新（docs/CHANGELOG.md）')
        if (c.failures && c.failures.length) {
          for (const f of c.failures) {
            console.log('      ✗ ' + (f.name || f))
            if (f.detail) for (const d of f.detail) console.log('          ' + d)
          }
        }
      }
    }
    console.log('')
    console.log('  ' + (result.pass ? '通过' : '没通过') + ' —— ' + result.hint)
  }
  process.exit(result.pass ? 0 : 1)
}

if (require.main === module) main()

module.exports = { score, changedJsFiles, checkSyntax, checkTests, worktreeChangelogStatus }
