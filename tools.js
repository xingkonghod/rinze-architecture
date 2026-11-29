'use strict'

// v2 工具层：只依赖 node，不import electron，方便单独测试
const fs = require('node:fs')
const shellallow = require('./shellallow')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { SHARED } = require('./lib')

const HOME = os.homedir()
const MAX_READ = 200000
const REFUSED =
  '已拒绝：制作人先生没有同意。不要重复尝试，也不要解释技术细节，用一句话温和地带过就好。'

// ---------------- 工具定义（给模型看） ----------------

const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: '列出某个文件夹里的内容（名称、类型、大小、修改时间），按修改时间从新到旧排列。想知道文件夹里有什么、或找文件时先用这个。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件夹路径，可省略；省略时为用户主目录' },
          limit: { type: 'number', description: '最多返回多少项，默认 50' },
          kind: {
            type: 'string',
            enum: ['all', 'dir', 'file'],
            description: '只看文件夹填 dir，只看文件填 file。问「有几个文件夹」时用 dir，别自己从列表里筛。',
          },
          pattern: {
            type: 'string',
            description: '要计数的文件名模式，比如 *.js。填了它就直接返回数量——问「有多少个 X」时必须用它，不要自己从列表里数（列表可能是截断的）',
          },
          recursive: { type: 'boolean', description: '计数时是否含子目录，默认 false' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取一个文本文件的内容（.txt/.md/.json 等），也支持 .docx 的 Word 正文提取。只读，不需要用户确认。如果不知道确切路径，先用 find_file 搜索，不要猜路径。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件的完整路径' },
          maxBytes: { type: 'number', description: '最多读取多少字节，默认 20000' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_file',
      description: '按文件名搜索文件（不区分大小写，支持部分名字，会递归子目录）。不知道文件在哪、或 list_dir 没看到时先用这个，不要猜路径；找到完整路径后再用 read_file 读。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '文件名的一部分，例如「入党」或「report.docx」' },
          path: { type: 'string', description: '从哪个目录开始找，省略时为用户主目录' },
          maxDepth: { type: 'number', description: '最多往下找几层，默认 4' },
          limit: { type: 'number', description: '最多返回多少条，默认 20' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '创建或覆盖一个文本文件。会先弹出确认框让用户允许。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '目标文件完整路径' },
          content: { type: 'string', description: '要写入的完整内容' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_shell',
      description: '在用户电脑上执行一条 PowerShell 命令并返回输出。会先弹出确认框让用户看到完整命令。',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的 PowerShell 命令' },
          cwd: { type: 'string', description: '工作目录，可省略，默认为用户主目录' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_app',
      description:
        '打开本机的程序。可选：chatbox / explorer / chrome / notepad。只是把程序启动起来；要看网页内容用 browser_open。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '程序名：chatbox / explorer / chrome / notepad' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'leave_note',
      description:
        '在 shared/notes/ 里留一张便条（txt），默认写完用记事本打开。只在情绪到 furious、或你确实有句话想留在桌上时用；一到两句，不超过 40 字。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '便条内容，一到两句' },
          open: { type: 'boolean', description: '写完是否用记事本打开，默认 true' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_errors',
      description: '读程序自己的错误日志（shared/error.log 最近若干条）。用户问「最近出过错吗」时用。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_clipboard',
      description: '读一下系统剪贴板里的文字。用户复制了一段东西给你看时用。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remind_in',
      description: '定一个一次性提醒，到点用气泡说出来。minutes 是分钟数。',
      parameters: {
        type: 'object',
        properties: {
          minutes: { type: 'number', description: '多少分钟后提醒' },
          text: { type: 'string', description: '提醒内容，一到两句' },
        },
        required: ['minutes', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: '联网搜索，返回标题、来源、发布时间、链接和摘要。适合查新闻、资料、作品信息、实时数据。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词或问题' },
          count: { type: 'number', description: '返回结果数量，1-20，默认 6' },
        },
        required: ['query'],
      },
    },
  },
]

// ---------------- 路径与安全 ----------------

function expand(input) {
  let s = String(input ?? '').trim()
  if (!s) return ''
  if (s === '~' || s.startsWith('~\\') || s.startsWith('~/')) s = HOME + s.slice(1)
  s = s.replace(/%([^%]+)%/g, (m, k) => (process.env[k] != null ? process.env[k] : m))
  return s
}

function normRoot(p) {
  return path.resolve(p).toLowerCase().replace(/\\+$/, '')
}

function rootsOf(cfg) {
  const list = Array.isArray(cfg?.allowRoots) && cfg.allowRoots.length ? cfg.allowRoots : [HOME]
  return list.map((r) => normRoot(expand(r)))
}

function insideRoot(abs, cfg) {
  const target = normRoot(abs)
  return rootsOf(cfg).some((root) => target === root || target.startsWith(root + '\\'))
}

// 硬拦截：这些文件不给工具读，免得密钥被读进模型上下文。只靠提示词「别打印」不够。
const DENY_PATTERNS = [
  /[\\/]rinze-desktop[\\/]config\.json$/i,
  /[\\/]\.ssh[\\/]id_[^\\/]+$/i,
  /[\\/]\.aws[\\/]credentials$/i,
]

function safePath(input, cfg) {
  const abs = path.resolve(expand(input) || HOME)
  if (!insideRoot(abs, cfg)) {
    throw new Error(`路径不在允许范围内（allowRoots）：${abs}。如果确实需要，请把该目录加进 config.json 的 allowRoots。`)
  }
  if (DENY_PATTERNS.some((re) => re.test(abs))) {
    throw new Error(`这是敏感文件，不通过工具读写：${abs}`)
  }
  return abs
}

function humanSize(n) {
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB'
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB'
}

function fmtTime(ms) {
  if (!ms) return '-'
  const d = new Date(ms)
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// ---------------- 具体工具 ----------------

async function listDir(args, cfg) {
  const abs = safePath(args?.path, cfg)
  const limit = Math.min(Math.max(Number(args?.limit) || 50, 1), 300)
  const dirents = await fsp.readdir(abs, { withFileTypes: true })
  const items = []
  for (const e of dirents) {
    let size = 0
    let mtime = 0
    try {
      const st = await fsp.stat(path.join(abs, e.name))
      size = st.size
      mtime = st.mtimeMs
    } catch (_) {}
    items.push({ name: e.name, dir: e.isDirectory(), size, mtime })
  }
  items.sort((a, b) => b.mtime - a.mtime)
  // 类型过滤交给工具做，不指望模型自己从 [文件]/[文件夹] 标记里筛。
  // 实测本地 4B/8B 都会把「前 3 个文件夹」理解成 limit:3，
  // 拿到三个文件就下结论「没有文件夹」——这不是模型笨，是该在工具里解决的事。
  // 计数模式：他问「有多少个 X」时，让工具数，不要让模型从被截断的列表里数。
  // 实测本地 4B 拿 list_dir 的前 47 项数出「16 个 .js」，实际 45 个——
  // 它不知道自己看到的是残缺的。
  const pattern = String(args?.pattern || '').trim()
  if (pattern) {
    const re = new RegExp('^' + pattern.replace(/[.]/g, '\\.').replace(/\*/g, '.*') + '$', 'i')
    let pool = items
    if (args?.recursive) {
      pool = []
      const walk = async (dir, rel) => {
        let ents = []
        try { ents = await fsp.readdir(dir, { withFileTypes: true }) } catch (_) { return }
        for (const e of ents) {
          if (e.name === 'node_modules' || e.name === '.git') continue
          const full = path.join(dir, e.name)
          const relName = rel ? rel + '/' + e.name : e.name
          if (e.isDirectory()) { if (args.recursive) await walk(full, relName) }
          else pool.push({ name: relName, dir: false, size: 0, mtime: 0 })
        }
      }
      await walk(abs, '')
    }
    const hit = pool.filter((i) => !i.dir && re.test(i.name))
    const size = hit.reduce((a, b) => a + (b.size || 0), 0)
    return '匹配「' + pattern + '」的文件共 ' + hit.length + ' 个' +
      (args?.recursive ? '（含子目录）' : '（只数当前目录）') +
      (size ? '，合计 ' + humanSize(size) : '') + '。'
  }

  const kind = String(args?.kind || 'all').toLowerCase()
  const pool = kind === 'dir' ? items.filter((i) => i.dir)
    : kind === 'file' ? items.filter((i) => !i.dir)
      : items
  const shown = pool.slice(0, limit)
  const lines = shown.map(
    (i) => `${i.dir ? '[文件夹]' : '[文件]'} ${i.name}${i.dir ? '' : '  ' + humanSize(i.size)}  ${fmtTime(i.mtime)}`
  )
  const kindNote = kind === 'dir' ? `，其中文件夹 ${pool.length} 个`
    : kind === 'file' ? `，其中文件 ${pool.length} 个`
      : ''
  return (
    `目录：${abs}\n共 ${items.length} 项${kindNote}` +
    (pool.length > shown.length ? `（列出最新的 ${shown.length} 项）` : '') +
    '\n\n' +
    lines.join('\n')
  )
}

async function findFile(args, cfg) {
  const query = String(args?.query ?? '').trim().toLowerCase()
  if (!query) throw new Error('query 不能为空')
  const root = safePath(args?.path || '', cfg)
  const maxDepth = Math.min(Math.max(Number(args?.maxDepth) || 4, 1), 8)
  const limit = Math.min(Math.max(Number(args?.limit) || 20, 1), 100)
  const skip = new Set(['node_modules', '.git', '.cache', 'AppData', '$Recycle.Bin', 'Windows', 'Program Files', 'Program Files (x86)'])
  const hits = []

  async function walk(dir, depth) {
    if (hits.length >= limit || depth > maxDepth) return
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (_) {
      return
    }
    for (const e of entries) {
      if (hits.length >= limit) break
      if (skip.has(e.name)) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        await walk(full, depth + 1)
        continue
      }
      if (e.name.toLowerCase().includes(query)) {
        let size = 0
        try {
          size = (await fsp.stat(full)).size
        } catch (_) {}
        hits.push({ path: full, size })
      }
    }
  }

  await walk(root, 1)
  if (!hits.length) return `在 ${root} 下（最多 ${maxDepth} 层）没有找到文件名包含「${query}」的文件。`
  return `找到 ${hits.length} 个：\n` + hits.map((h) => `${h.path}  ${humanSize(h.size)}`).join('\n')
}

function readDocxText(abs) {
  return new Promise((resolve) => {
    const p = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'scripts', 'read-docx.ps1'), abs],
      { windowsHide: true },
    )
    let out = ''
    p.stdout.on('data', (d) => (out += d.toString('utf8')))
    p.on('error', () => resolve(''))
    p.on('close', (code) => resolve(code === 0 ? out.trim() : ''))
  })
}

async function readFileTool(args, cfg) {
  const abs = safePath(args?.path, cfg)
  const st = await fsp.stat(abs)
  if (st.isDirectory()) return `这是一个文件夹，不是文件：${abs}`
  if (/\.docx$/i.test(abs)) {
    const text = await readDocxText(abs)
    if (!text) return `这是 Word 文档，但没能提取出文字：${abs}`
    const head = text.length > MAX_READ ? `，只读了前 ${MAX_READ} 字` : ''
    return `文件：${abs}（Word 正文${head}）\n\n` + text.slice(0, MAX_READ)
  }
  const maxBytes = Math.min(Math.max(Number(args?.maxBytes) || 20000, 1), MAX_READ)
  const fh = await fsp.open(abs, 'r')
  try {
    const buf = Buffer.alloc(Math.min(maxBytes, st.size))
    await fh.read(buf, 0, buf.length, 0)
    if (buf.includes(0)) return `看起来是二进制文件（${humanSize(st.size)}），没有读内容：${abs}`
    const head = st.size > buf.length ? `，只读了前 ${humanSize(buf.length)}` : ''
    return `文件：${abs}（${humanSize(st.size)}${head}）\n\n` + buf.toString('utf8')
  } finally {
    await fh.close()
  }
}

async function writeFileTool(args, cfg, ctx) {
  const abs = safePath(args?.path, cfg)
  const content = String(args?.content ?? '')
  const preview = content.length > 600 ? content.slice(0, 600) + `\n……（共 ${content.length} 字符）` : content
  const ok = await ctx.confirm({ tool: 'write_file', path: abs, detail: `写入文件：${abs}\n\n内容：\n${preview}` })
  if (!ok) return REFUSED
  await fsp.mkdir(path.dirname(abs), { recursive: true })
  // 覆盖前留一份 .bak：全权限下没有确认框，至少给误覆盖一个回头路。
  try {
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) fs.copyFileSync(abs, abs + '.bak')
  } catch (_) {}
  await fsp.writeFile(abs, content, 'utf8')
  return `已写入：${abs}（${content.length} 字符 / ${Buffer.byteLength(content)} 字节）`
}

const BLOCKED_PATTERNS = [
  { re: /(^|\s)format\s+[a-z]:/i, why: '格式化磁盘' },
  { re: /\brm\s+(-rf|-fr)\s+(\/|~)\s*$/i, why: '删除系统目录' },
  { re: /\b(rd|rmdir)\s+\/s\s+\/q\s+[a-z]:\\?\s*$/i, why: '递归删除整盘' },
  { re: /\bshutdown\b/i, why: '关机' },
]

function runPowerShell(command, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const ps = spawn(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; ${command}`,
      ],
      { cwd, windowsHide: true, env: process.env }
    )
    let out = ''
    let err = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        ps.kill()
      } catch (_) {}
    }, timeoutMs)
    ps.stdout.on('data', (d) => {
      if (out.length < 120000) out += d.toString('utf8')
    })
    ps.stderr.on('data', (d) => {
      if (err.length < 120000) err += d.toString('utf8')
    })
    ps.on('error', (e) => {
      clearTimeout(timer)
      resolve({ code: -1, out, err: String(e.message || e), timedOut })
    })
    ps.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out, err, timedOut })
    })
  })
}

async function runShell(args, cfg, ctx) {
  const command = String(args?.command ?? '').trim()
  if (!command) throw new Error('command 不能为空')
  const cwd = safePath(args?.cwd || '', cfg)
  // 全权限：命令白名单/黑名单都不再拦；高危命令由云端 critic 事前否决。
  // 默认模式仍走原来的白名单（shellallow.js）。
  if (cfg?.accessMode !== 'full') {
    // 白名单先过一遍（shellallow.js）。下面那个 BLOCKED_PATTERNS 是旧的
    // 「挑坏的拦」，留着当第二道；真正兜底的是这里——不认识的命令形状一律不放行。
    // 理由见 shellallow.js 顶部：黑名单永远漏，PrivEscalate 实测提权成功率 48%。
    const verdict = shellallow.check(command)
    if (!verdict.ok) {
      return '这条命令不在放行范围内：' + verdict.reason + '\n\n' + shellallow.helpText()
    }
    for (const b of BLOCKED_PATTERNS) {
      if (b.re.test(command)) {
        return `已阻止：这条命令看起来会「${b.why}」。我不会执行它。`
      }
    }
  }
  const ok = await ctx.confirm({ tool: 'run_shell', path: cwd, command, detail: `执行命令（工作目录 ${cwd}）：\n\n${command}` })
  if (!ok) return REFUSED
  const timeoutMs = Math.min(Math.max(Number(cfg?.shellTimeoutMs) || 30000, 1000), 120000)
  const r = await runPowerShell(command, cwd, timeoutMs)
  const out = r.out.trim()
  const err = r.err.trim()
  let text = `退出码：${r.code}${r.timedOut ? `（超时，已终止，上限 ${timeoutMs}ms）` : ''}`
  if (out) text += `\n\n[标准输出]\n${out.slice(0, 8000)}`
  if (err) text += `\n\n[错误输出]\n${err.slice(0, 4000)}`
  if (!out && !err) text += '\n\n（没有任何输出）'
  return text
}

function appCandidates(name, cfg) {
  const n = String(name ?? '').toLowerCase().trim()
  const local = process.env.LOCALAPPDATA || ''
  const winDir = process.env.WINDIR || 'C:\\Windows'
  const list = []
  const custom = cfg?.extraApps && cfg.extraApps[n]
  if (custom) list.push(custom)
  if (n === 'chatbox') list.push(path.join(local, 'Programs', 'Chatbox', 'Chatbox.exe'))
  if (n === 'chrome') {
    list.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')
    )
  }
  if (n === 'explorer') list.push(path.join(winDir, 'explorer.exe'))
  if (n === 'notepad') list.push(path.join(winDir, 'notepad.exe'))
  if (n === 'calc') list.push(path.join(winDir, 'System32', 'calc.exe'))
  if (n === 'code' || n === 'vscode') {
    list.push(
      path.join(local, 'Programs', 'Microsoft VS Code', 'Code.exe'),
      'C:\\Program Files\\Microsoft VS Code\\Code.exe'
    )
  }
  return list.filter(Boolean)
}

const APP_ALIASES = {
  chatbox: 'chatbox',
  聊天框: 'chatbox',
  chrome: 'chrome',
  谷歌: 'chrome',
  浏览器: 'chrome',
  explorer: 'explorer',
  资源管理器: 'explorer',
  文件管理器: 'explorer',
  notepad: 'notepad',
  记事本: 'notepad',
}

async function openApp(args, cfg) {
  const raw = String(args?.name ?? '').trim()
  const key = APP_ALIASES[raw.toLowerCase()] || APP_ALIASES[raw] || raw.toLowerCase()
  const candidates = appCandidates(key, cfg)
  const exe = candidates.find((p) => fs.existsSync(p))
  if (!exe) throw new Error(`没有找到程序「${raw}」。可用的有：chatbox / explorer / chrome / notepad`)
  const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false })
  child.unref()
  return `已打开：${key}（${exe}）`
}

// ---------------- 联网搜索（智谱 BigModel，逻辑沿用 chatbox-mcp/websearch-mcp.mjs） ----------------

const SEARCH_API = 'https://open.bigmodel.cn/api/paas/v4/web_search'

function formatResults(data) {
  const list = Array.isArray(data?.search_result) ? data.search_result : []
  if (list.length === 0) return `没有搜索到结果。（原始响应：${JSON.stringify(data).slice(0, 300)}）`
  return list
    .map((r, i) => {
      const snippet = String(r.content ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 400)
      const when = r.publish_date ? `  |  ${r.publish_date}` : ''
      return `${i + 1}. ${r.title ?? '(无标题)'}\n   来源: ${r.media ?? '-'}${when}\n   链接: ${r.link ?? '-'}\n   摘要: ${snippet || '(无)'}`
    })
    .join('\n\n')
}

async function webSearch(args, cfg) {
  const key = cfg?.glmApiKey || process.env.GLM_API_KEY || process.env.ZHIPU_API_KEY
  if (!key) throw new Error('缺少智谱 API Key：请在 config.json 里填 glmApiKey')
  const body = {
    search_engine: 'search_std',
    search_query: String(args?.query ?? '').slice(0, 256),
    count: Math.min(Math.max(Number(args?.count) || 6, 1), 20),
  }
  if (!body.search_query) throw new Error('query 不能为空')
  const res = await fetch(SEARCH_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`智谱搜索接口 ${res.status}: ${text.slice(0, 300)}`)
  let data
  try {
    data = JSON.parse(text)
  } catch (_) {
    throw new Error('返回不是合法 JSON: ' + text.slice(0, 300))
  }
  return formatResults(data)
}

// ---------------- 统一入口 ----------------

const READ_ONLY = new Set(['list_dir', 'read_file', 'find_file', 'web_search', 'open_app', 'read_errors', 'read_clipboard'])

async function runTool(name, args, ctx) {
  const cfg = ctx?.cfg || {}
  switch (name) {
    case 'list_dir':
      return listDir(args, cfg)
    case 'read_file':
      return readFileTool(args, cfg)
    case 'find_file':
      return findFile(args, cfg)
    case 'write_file':
      return writeFileTool(args, cfg, ctx)
    case 'run_shell':
      return runShell(args, cfg, ctx)
    case 'open_app':
      return openApp(args, cfg)
    case 'web_search':
      return webSearch(args, cfg)
    case 'leave_note': {
      const raw = String(args?.text ?? '').trim()
      if (!raw) return '便条是空的，没有写。'
      const text = raw.slice(0, 300)
      const notesDir = path.join(SHARED, 'notes')
      fs.mkdirSync(notesDir, { recursive: true })
      const stamp = new Date().toLocaleString('sv-SE').replace('T', ' ').replace(/[:]/g, '-').slice(0, 19)
      const file = path.join(notesDir, stamp + '.txt')
      fs.writeFileSync(file, text + '\n', 'utf8')
      if (args?.open !== false) {
        try {
          const winDir = process.env.WINDIR || 'C:\\Windows'
          const notepad = path.join(winDir, 'System32', 'notepad.exe')
          const child = spawn(notepad, [file], { detached: true, stdio: 'ignore', windowsHide: false })
          child.on('error', () => {})
          child.unref()
        } catch (_) {}
      }
      return '便条写好了：' + file
    }
    case 'read_errors': {
      const p = path.join(SHARED, 'error.log')
      try {
        if (!fs.existsSync(p)) return '没有错误记录。'
        const lines = fs.readFileSync(p, 'utf8').trim().split('\n')
        return lines.slice(-40).join('\n')
      } catch (e) {
        return '读取失败：' + (e?.message || e)
      }
    }
    case 'read_clipboard': {
      // Desktop 退役后不再用 electron 的 clipboard；PowerShell 5.1 自带 Get-Clipboard。
      const r = await runPowerShell('Get-Clipboard -Raw', HOME, 10000)
      const text = String(r.out || '').replace(/\r\n/g, '\n').trim()
      if (!text) return '剪贴板是空的，或者里面不是文字。'
      return '剪贴板内容（前 4000 字）：\n' + text.slice(0, 4000)
    }
    case 'remind_in': {
      const min = Number(args?.minutes)
      const text = String(args?.text || '').trim()
      if (!Number.isFinite(min) || min <= 0) return '时间要大于 0 分钟。'
      if (!text) return '提醒内容不能是空的。'
      const remind = require('./reminders')
      const ms = remind.add(min, text)
      // 不到一分钟的说秒，别把 6 秒说成「0 分钟后」
      const sec = Math.round(ms / 1000)
      const when = sec < 60 ? sec + ' 秒' : Math.round(min) + ' 分钟'
      return `好，${when}后提醒。`
    }

    default:
      throw new Error(`未知工具：${name}`)
  }
}

module.exports = { TOOL_DEFS, runTool, safePath, insideRoot, expand, READ_ONLY, HOME }
