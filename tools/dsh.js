'use strict'
// 把整件复杂活交给 DSH：dsh headless 会起一套完整代理（能读写文件、跑命令、改代码）。
// 需要 DEEPSEEK_API_KEY，brain 的云端配置里就有，直接传给它。

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { ROOT, SHARED } = require('../lib')
const { readAppCloud } = require('../config')

// ---------------- 把整件复杂活交给 DSH ----------------
// dsh headless "<任务>" 会起一套完整的代理：能读写文件、跑命令、改代码，做完把结果打出来。
// 需要 DEEPSEEK_API_KEY，brain 的云端配置里就有，直接传给它。

const DSH_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'dsh_task',
      description:
        '把一整件复杂活儿交给 DSH 代理去做（它能读写文件、跑命令、改代码）。' +
        '适合多步骤的活；简单的开网页、点按钮、读文件直接做更快。' +
        'mode=continue 是接着上一次那件事继续做（它记得之前做过什么）。' +
        'cwd 指定在哪个目录干活，不填就用默认工作区。' +
        '同一时间只能跑一件事，正在跑的时候再叫会被拒绝。',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', description: '任务描述；继续时写这次要接着做什么' },
          mode: { type: 'string', enum: ['new', 'continue'], description: 'new=新任务（默认），continue=接着上次' },
          cwd: { type: 'string', description: '工作目录，例如 C:\\Users\\<user>\\desktop-rinze' },
          timeout_sec: { type: 'number', description: '最多跑多少秒，默认 600，上限 1800' },
        },
        required: ['task'],
      },
    },
  },
]


const DSH_CMD = path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'dsh.cmd')
const DSH_TIMEOUT_MS = 600000
const DSH_TIMEOUT_MAX_MS = 1800000
// 同时只允许一个 DSH 任务：两个代理同时改同一个仓库会把文件搞乱
let dshBusy = false
const DSH_SESSION_FILE = path.join(SHARED, 'dsh-session.json')

function readDshSession() {
  try {
    return String(JSON.parse(fs.readFileSync(DSH_SESSION_FILE, 'utf8')).sessionId || '')
  } catch (_) {
    return ''
  }
}

function saveDshSession(id) {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.writeFileSync(DSH_SESSION_FILE, JSON.stringify({ sessionId: id, at: new Date().toISOString() }), 'utf8')
  } catch (_) {}
}

// --json 会吐一行行事件，里面有 sessionId 和最终的 final.text。
// 拿到 sessionId 存下来，下次用 --session-id 就能接着上次的对话继续。
function runDsh(task, sessionId, opts = {}) {
  return new Promise((resolve) => {
    const cfg = readAppCloud()
    const env = { ...process.env }
    if (cfg.apiKey) env.DEEPSEEK_API_KEY = cfg.apiKey

    const args = ['/c', DSH_CMD, 'headless', '--json']
    if (sessionId) args.push('--session-id', sessionId)
    args.push(task)

    const workDir = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : ROOT
    const limit = Math.min(Math.max(Number(opts.timeoutMs) || DSH_TIMEOUT_MS, 30000), DSH_TIMEOUT_MAX_MS)

    const p = spawn('cmd', args, { cwd: workDir, env, windowsHide: true })

    let out = ''
    let err = ''
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      try {
        spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true })
      } catch (_) {}
      resolve({ ok: false, text: `DSH 跑太久（超过 ${Math.round(limit / 1000)} 秒），我先把它停下来了。` })
    }, limit)

    p.stdout.on('data', (d) => {
      out += d.toString()
      if (out.length > 400000) out = out.slice(-200000)
    })
    p.stderr.on('data', (d) => (err += d.toString()))
    p.on('error', (e) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ ok: false, text: 'DSH 起不来：' + String(e.message || e) })
    })
    p.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)

      let sid = ''
      let final = ''
      const texts = []
      for (const line of out.split('\n')) {
        const s = line.trim()
        if (!s.startsWith('{')) continue
        try {
          const ev = JSON.parse(s)
          if (ev.type === 'session' && ev.sessionId) sid = ev.sessionId
          else if (ev.type === 'final' && typeof ev.text === 'string') final = ev.text
          else if (ev.type === 'text' && typeof ev.text === 'string') texts.push(ev.text)
        } catch (_) {}
      }
      if (sid) saveDshSession(sid)

      const body = (final || texts.join('') || err || '').trim()
      resolve({ ok: code === 0, text: body || '（DSH 没有输出）', sessionId: sid })
    })
  })
}

async function runDshTool(args) {
  const task = String(args?.task || '').trim()
  if (!task) return '要交给它做什么？'
  if (!fs.existsSync(DSH_CMD)) return '找不到 dsh 命令，可能要重装。'
  if (dshBusy) return 'DSH 现在正忙着一件别的事，等它做完再说——两个代理同时改文件会把仓库搞乱。'

  const mode = String(args?.mode || 'new').toLowerCase()
  const prev = readDshSession()
  const useSession = mode === 'continue' && prev ? prev : ''

  const cwdRaw = String(args?.cwd || '').trim()
  const cwd = cwdRaw && fs.existsSync(cwdRaw) ? cwdRaw : ''
  if (cwdRaw && !cwd) return `目录不存在：${cwdRaw}`

  const timeoutMs = Number(args?.timeout_sec) > 0 ? Number(args.timeout_sec) * 1000 : DSH_TIMEOUT_MS

  dshBusy = true
  const started = Date.now()
  let r
  try {
    r = await runDsh(task, useSession, { cwd, timeoutMs })
  } finally {
    dshBusy = false
  }

  const secs = Math.round((Date.now() - started) / 1000)
  const body = String(r.text || '').slice(0, 3000)
  const truncated = String(r.text || '').length > 3000 ? '\n（输出太长，后面截掉了）' : ''
  const where = cwd ? `（在 ${cwd} 里）` : ''

  if (r.ok) {
    return (
      (useSession ? 'DSH 接着上次做完了' : 'DSH 做完了') +
      where +
      `，用了 ${secs} 秒。它的回报：\n` +
      body +
      truncated
    )
  }
  return `DSH 没跑成功${where}（${secs} 秒）。它的输出：\n` + body + truncated
}

module.exports = { DSH_TOOLS, runDshTool }
