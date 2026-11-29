'use strict'
// 命令白名单：只放行**认得出来是安全的**命令形状。
//
// 为什么不用黑名单（2026-10-28 的决定）：
//   原来 agent.js 里是
//     const DANGER = ['remove-item','rmdir','del /','format ','reg delete','shutdown','taskkill','rm -rf']
//   这属于「挑坏的拦」，永远漏。PrivEscalate（2609.09087）实测 LLM agent
//   做 Linux 提权的端到端成功率 48%，平均 0.76 美元一次——它不需要懂漏洞，
//   提权有很多傻瓜化路子（改 PATH、写启动项、计划任务、服务配置）。
//   黑名单挡不住这些，因为它只认识自己列出来的那些词。
//
// 白名单的代价是「合法的也会被挡」。这是刻意的：被挡会让人知道，
// 漏放会让人不知道。前者可恢复，后者不可。
//
// 放行三类：
//   1. 只读 cmdlet（Get-* / Select-* / Where-Object / Measure-Object / Test-Path …）
//   2. 解释器（python / node / py）——但要拦「-c 里塞管道」这种
//   3. 只读的外部命令（git 的 status/log/diff、curl 的 GET、where、whoami）
//
// 一律拒绝：
//   · 重定向（> >>）——写文件有 write_file，不需要走 shell
//   · 管道到未知命令
//   · Invoke-Expression / iex / Start-Process / cmd /c / powershell -c
//   · 任何 Set-/New-/Remove-/Move-/Copy-/Rename-/Stop-/Start-/Restart- 开头的 cmdlet

// 只读 cmdlet 白名单（小写，不带模块前缀）
const READ_CMDLETS = new Set([
  'get-childitem', 'get-content', 'get-item', 'get-itemproperty', 'get-location',
  'get-date', 'get-process', 'get-service', 'get-command', 'get-help',
  'get-member', 'get-unique', 'get-random', 'get-host', 'get-variable',
  'get-history', 'get-disk', 'get-volume', 'get-psdrive', 'get-computerinfo',
  'get-filehash', 'get-acl', 'get-childitem',
  'select-object', 'select-string', 'sort-object', 'group-object',
  'where-object', 'foreach-object', 'measure-object', 'compare-object',
  'format-table', 'format-list', 'format-wide', 'out-string', 'out-host',
  'out-null', 'write-output', 'write-host', 'test-path', 'test-connection',
  'resolve-path', 'split-path', 'join-path', 'convertto-json', 'convertfrom-json',
  'convertto-csv', 'convertfrom-csv', 'measure-command',
])

// 只读外部命令（第一个词）
const READ_EXT = new Set([
  'where', 'where.exe', 'whoami', 'hostname', 'ver', 'dir', 'type', 'findstr',
  'echo', 'tree', 'set', 'systeminfo', 'ipconfig', 'ping', 'nslookup', 'tasklist',
])

// 解释器：命令第一个词是这些，允许（但里面不能再套 shell）
const INTERPRETERS = new Set(['python', 'python3', 'py', 'node', 'npx', 'uv'])

// 外部命令：只放行只读子命令
const EXT_SUB = {
  git: new Set(['status', 'log', 'diff', 'show', 'branch', 'remote', 'rev-parse', 'ls-files', 'config']),
  // curl 默认就是 GET（只读），所以反过来：只黑掉会改动/写盘的参数
  curl: { anyFlag: true, denyFlags: ['-X', '--request', '-d', '--data', '-F', '--form', '-T', '--upload-file', '-o', '-O', '--output', '--remote-name'] },
  npm: new Set(['list', 'ls', 'view', 'outdated']),
  pip: new Set(['list', 'show', 'freeze']),
  ollama: new Set(['list', 'ps', 'show']),
}

// 出现就整条拒绝的词（连解释器里也不允许）
const HARD_DENY = [
  'invoke-expression', 'iex ', 'start-process', 'stop-process', 'saps',
  'cmd /c', 'cmd.exe', 'powershell -c', 'powershell -command', 'pwsh -c',
  'invoke-webrequest', 'invoke-restmethod', 'iwr ', 'irm ',
  'set-executionpolicy', 'add-mpPreference', 'new-psdrive',
  '&', // 调用运算符：& $x 能执行任意东西
]

// 重定向：写文件有 write_file，shell 里不需要
const REDIRECT = /(^|[^0-9])>>?(?![>&])/

function norm(word) {
  return String(word || '').toLowerCase().replace(/^[&.]/, '').replace(/\.exe$/, '')
}

/** 把命令切成若干段（; && || | 换行），每段独立判定 */
function segments(cmd) {
  return String(cmd || '')
    .split(/;|&&|\|\||\||\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
}

function firstWord(seg) {
  const m = seg.match(/^("[^"]+"|'[^']+'|\S+)/)
  return m ? m[1].replace(/^["']|["']$/g, '') : ''
}

/**
 * 检查一条命令。
 * @returns {{ok: boolean, reason?: string}}
 */
function check(cmd) {
  const raw = String(cmd || '')
  if (!raw.trim()) return { ok: false, reason: '命令是空的' }

  const low = raw.toLowerCase()
  for (const bad of HARD_DENY) {
    if (low.includes(bad)) return { ok: false, reason: `命令里出现了「${bad}」，白名单里不放行` }
  }
  if (REDIRECT.test(raw)) {
    return { ok: false, reason: '不通过 shell 写文件（重定向）；要写文件用 write_file 工具' }
  }

  const segs = segments(raw)
  if (!segs.length) return { ok: false, reason: '命令是空的' }

  for (const seg of segs) {
    const w = norm(firstWord(seg))
    if (!w) return { ok: false, reason: '有空的一段命令' }

    // 1. 只读 cmdlet
    if (READ_CMDLETS.has(w)) continue
    // 2. 只读外部命令
    if (READ_EXT.has(w)) continue
    // 3. 解释器
    if (INTERPRETERS.has(w)) {
      // 解释器后面不能再用 -c / -e 塞任意代码（那等于绕过白名单）
      if (/\s-(c|e|Command|EncodedCommand)\s/.test(' ' + seg + ' ')) {
        return { ok: false, reason: `${w} 的 -c/-e 内联代码不放行；请写成脚本文件再运行` }
      }
      continue
    }
    // 4. 带只读子命令的外部命令
    if (EXT_SUB[w]) {
      const rule = EXT_SUB[w]
      const parts = seg.split(/\s+/).slice(1)
      if (rule && rule.anyFlag) {
        // 反向判：这类命令默认就是只读（curl 默认 GET），
        // 只黑掉会改动服务端或写盘的参数
        const bad = parts.find((p) =>
          rule.denyFlags.some((d) => {
            const lp = p.toLowerCase()
            const ld = d.toLowerCase()
            return lp === ld || lp.startsWith(ld + '=') || (ld.length === 2 && lp.startsWith(ld))
          }),
        )
        if (bad) return { ok: false, reason: `${w} 不允许 ${bad}（会改动服务端或写盘）` }
        continue
      }
      const hit = parts.find((p) => rule.has(p.toLowerCase()))
      if (hit) continue
      return { ok: false, reason: `${w} 只放行 ${[...rule].join('/')}；这条不是` }
    }
    return { ok: false, reason: `「${w}」不在白名单里（只放行只读查询、解释器、git/curl 只读子命令）` }
  }
  return { ok: true }
}

/** 给模型看的说明，避免它瞎猜为什么被拒 */
function helpText() {
  return [
    'shell 只允许这些：',
    '· 只读查询：Get-ChildItem / Get-Content / Get-Date / Get-Process / Test-Path / Select-String / Measure-Object / Sort-Object / Format-Table …',
    '· 解释器：python / node / py（要写成脚本文件，不支持 -c 内联）',
    '· 只读外部命令：git status/log/diff/show、curl（只读参数）、where、whoami、list_dir 类',
    '不允许：重定向写文件、删除/移动/复制/改名、启动进程、Invoke-Expression、cmd /c。',
    '要写文件请用 write_file，要读目录用 list_dir——比 shell 快也不占额度。',
  ].join('\n')
}

module.exports = { check, helpText, READ_CMDLETS, READ_EXT, INTERPRETERS, EXT_SUB, HARD_DENY }
