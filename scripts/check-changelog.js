'use strict'
// 检查：改了代码就必须在 docs/CHANGELOG.md 里记一条。
//
// 为什么要有这个脚本：
//   约定写在 AGENTS.md 里没人执行——包括写它的 agent 自己。
//   这个仓库换过好几个接手者，每次都在重写同一块，
//   因为代码里只有「是什么」，没有「为什么」。
//   所以把「记日志」从道德要求变成机械检查。
//
// 用法：
//   node scripts/check-changelog.js            检查最后一次提交
//   node scripts/check-changelog.js --staged   检查暂存区（pre-commit 用）
//   node scripts/check-changelog.js --soft     只警告不失败（临时用）

const { execSync } = require('node:child_process')

function sh(cmd) {
  return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], cwd: require('node:path').resolve(__dirname, '..') })
}

// This checks presence/content structure, not whether the prose is truthful.
function validateChangelogContent(text) {
  const entries = String(text).replace(/\r\n/g, '\n').split(/^##\s+/m)
  const latest = entries.length > 1 ? entries[1] : entries[0]
  const clean = latest.replace(/<!--[\s\S]*?-->/g, '')
  const fields = [...clean.matchAll(/^[\t ]*(?:[-*][\t ]+)?(?:\*\*)?(思路|过程|验证|回滚|坑)(?:\*\*)?(?:[\t \u3000：:]+(.*)|[\t ]*)$/gm)]
  const missing = []
  for (const name of ['思路', '过程', '验证', '回滚', '坑']) {
    const matches = fields.filter((field) => field[1] === name)
    if (matches.length !== 1) { missing.push(name); continue }
    const field = matches[0]
    const next = fields[fields.indexOf(field) + 1]
    const content = (field[2] || '') + clean.slice(field.index + field[0].length, next ? next.index : clean.length)
    if (!/[\p{L}\p{N}]/u.test(content)) missing.push(name)
  }
  return { ok: missing.length === 0, missing }
}

// 这些改动不需要记日志
const EXEMPT = [
  /^docs\//,
  /^shared\//,
  /\.md$/,
  /\.lock$/,
  /^results\//,
  /^safety\/results\//,
  /^\.gitignore$/,
  /^msg\.tmp$/,
  /^voices\//, // 录音数据
  /^skills-candidates\//, // 技能候选（运行时生成）
  /\.jsonl$/, // 数据流水一律不算代码
  /\.json$/, // 数据快照同上
]

function filesFor(mode) {
  const command = mode === 'staged'
    ? 'git diff --cached --no-renames --name-only -z'
    : 'git show --no-renames --name-only --pretty=format: -z HEAD'
  return sh(command).split('\0').filter(Boolean)
}

function main() {
  const args = process.argv.slice(2)
  const mode = args.includes('--staged') ? 'staged' : 'commit'
  const soft = args.includes('--soft')

  let files
  try {
    files = filesFor(mode)
  } catch (error) {
    console.error('  [changelog] Git failed: ' + error.message)
    if (!soft) process.exit(1)
    return
  }
  if (!files.length) {
    console.log('  [changelog] 没有改动，跳过')
    return
  }

  const code = files.filter((f) => !EXEMPT.some((re) => re.test(f)))
  const touchedLog = files.some((f) => f === 'docs/CHANGELOG.md')

  if (!code.length) {
    console.log('  [changelog] 只改了文档/运行时产物，不需要记日志')
    return
  }

  if (touchedLog) {
    try {
      const revision = mode === 'staged' ? ':docs/CHANGELOG.md' : 'HEAD:docs/CHANGELOG.md'
      const content = validateChangelogContent(sh('git show ' + revision))
      if (!content.ok) throw new Error('latest entry has empty/missing fields: ' + content.missing.join(' / '))
      console.log(`  [changelog] OK：改了 ${code.length} 个代码文件，日志最新条目五字段均非空（不核实陈述真实性）`)
    } catch (error) {
      console.error('  [changelog] ' + error.message)
      if (!soft) process.exit(1)
    }
    return
  }

  console.error('')
  console.error('  ✗ 改了代码但没更新 docs/CHANGELOG.md')
  console.error('')
  console.error('    这次碰到的代码文件：')
  for (const f of code.slice(0, 10)) console.error('      ' + f)
  if (code.length > 10) console.error(`      …还有 ${code.length - 10} 个`)
  console.error('')
  console.error('    去 docs/CHANGELOG.md 顶部加一条，字段照抄：')
  console.error('      思路 / 过程 / 验证 / 回滚 / 坑')
  console.error('    「验证」里必须有数字，没验成也照实写。')
  console.error('')
  if (soft) {
    console.error('    （--soft 模式：只是警告，不拦）')
    return
  }
  process.exit(1)
}

if (require.main === module) main()

module.exports = { main, filesFor, validateChangelogContent }
