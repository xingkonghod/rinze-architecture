'use strict'
// 代码执行：只跑 Python / Node，落在临时目录，20 秒超时，输出截断。
// 不碰 PowerShell，避免变成「随便执行命令」的后门。
// 技能不预先塞进上下文，只给两个入口工具：list_skills / run_skill。

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { SHARED } = require('../lib')
const skills = require('../skills')
const { load } = require('../config')

const cfg = load()
const OLLAMA = cfg.ollama
const LOCAL_MODEL = cfg.model

// ---------------- 代码执行 ----------------
// 只跑 Python / Node，落在临时目录，20 秒超时，输出截断。
// 不碰 PowerShell，避免变成「随便执行命令」的后门。

const CODE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'run_code',
      description:
        '运行一小段 Python 或 Node 代码，把 stdout/stderr 拿回来。用来算数、处理文件、验证想法。20 秒超时。' +
        '代码里必须把结果打印出来（Python 用 print，Node 用 console.log），否则你会拿到空结果、只能靠猜。',
      parameters: {
        type: 'object',
        properties: {
          language: { type: 'string', enum: ['python', 'node'], description: '语言' },
          code: { type: 'string', description: '完整可运行的代码' },
        },
        required: ['language', 'code'],
      },
    },
  },
]

function logCode(language, code, result, ms) {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.appendFileSync(
      path.join(SHARED, 'code.log'),
      `${new Date().toISOString()}\t${language}\t${String(code).replace(/\s+/g, ' ').slice(0, 200)}\t${ms}ms\t${String(result).replace(/\s+/g, ' ').slice(0, 200)}\n`,
      'utf8',
    )
  } catch (_) {}
}

function runCode(args) {
  const started = Date.now()
  const lang = String(args?.language || 'python').toLowerCase() === 'node' ? 'node' : 'python'
  const code = String(args?.code || '')
  if (!code.trim()) return Promise.resolve('代码是空的。')

  const python = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python310', 'python.exe')
  const exe = lang === 'node' ? process.execPath : python
  if (!fs.existsSync(exe)) return Promise.resolve(`找不到 ${lang} 解释器：${exe}`)

  const file = path.join(os.tmpdir(), `rinze-code-${Date.now()}.${lang === 'node' ? 'js' : 'py'}`)
  try {
    fs.writeFileSync(file, code, 'utf8')
  } catch (e) {
    return Promise.resolve('写临时文件失败：' + String(e.message || e))
  }

  return new Promise((resolve) => {
    execFile(exe, [file], { timeout: 20000, maxBuffer: 4 << 20, windowsHide: true }, (err, stdout, stderr) => {
      try {
        fs.unlinkSync(file)
      } catch (_) {}
      const parts = []
      if (stdout && stdout.trim()) parts.push(stdout.trim())
      if (stderr && stderr.trim()) parts.push('[stderr] ' + stderr.trim())
      if (err && err.killed) parts.push('[超时] 20 秒没跑完，已经终止。')
      else if (err && !parts.length) parts.push('[退出码] ' + (err.code ?? '?'))
      const text = (parts.join('\n') || '（没有输出）').slice(0, 4000)
      logCode(lang, code, text, Date.now() - started)
      resolve(text)
    })
  })
}

// 技能不预先塞进上下文，只给两个入口工具：
// list_skills 看清单；run_skill 把活丢给「执行器」模型跑，凛世只拿结果——
// 这样技能文档的英文腔调不会污染她的人格。
const SKILL_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_skills',
      description: '列出技能库里所有技能的名字和一句话说明。只在确实需要某种专门做法时才调用。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_skill',
      description:
        '让执行器按某个技能去做一件事，返回结果摘要给你。比如 skill="pdf", task="把 a.pdf 里的文字提取出来"。执行器的输出会回到你这里，你再用自己的话告诉他。',
      parameters: {
        type: 'object',
        properties: {
          skill: { type: 'string', description: '技能名，先 list_skills 看有哪些' },
          task: { type: 'string', description: '具体要做什么，写清楚' },
        },
        required: ['skill', 'task'],
      },
    },
  },
]

async function runSkillTool(name, args) {
  console.log(`[skill] ${name} ${JSON.stringify(args || {})}`)
  if (name === 'list_skills') {
    const list = skills.list()
    return list.map((s) => `${s.name}：${s.description}`).join('\n') || '技能库是空的。'
  }

  const got = skills.read(args?.skill || args?.name)
  if (!got) return `没有找到技能「${args?.skill || args?.name}」。先用 list_skills 看看。`
  const task = String(args?.task || '').trim() || '说明这个技能能做什么、怎么用'

  // 执行器用同一个本地模型，但给它一套干净的系统提示，不掺人设
  const r = await fetch(`${OLLAMA}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: LOCAL_MODEL,
      messages: [
        {
          role: 'system',
          content:
            'You are a task executor. Follow the skill document exactly and produce the requested result. ' +
            'Output only the result itself: no greetings, no meta commentary, no "let me know if". ' +
            'Be concise. Reply in the same language as the task.',
        },
        { role: 'user', content: `SKILL DOCUMENT:\n\n${got.text}\n\n---\n\nTASK:\n${task}` },
      ],
      stream: false,
      temperature: 0.4,
    }),
  })
  if (!r.ok) return '执行器调用失败：HTTP ' + r.status
  const j = await r.json()
  const out = String(j?.choices?.[0]?.message?.content || '').trim()
  if (!out) return '执行器没有返回内容。'
  return out.slice(0, 2000)
}

module.exports = { CODE_TOOLS, runCode, SKILL_TOOLS, runSkillTool }
