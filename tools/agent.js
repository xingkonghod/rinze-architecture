'use strict'
// agent_task：把多步活交给凛世自己的执行器（agent.js），不走 DSH。
//
// 为什么换掉 dsh_task：
//   2026-11-01 起 DSH 每千步收 5 元。我们自建一步约 0.0029 元，千步约 2.9 元。
//   而且自建的执行器能控制：状态落盘可续跑、子目标刷新、成本上限、
//   读写分权、危险命令拒绝、外部内容隔离。
//
// 这个文件只做「工具壳」，实际循环在 agent.js。
// 注意循环依赖：agent.js 要 require('./tools/index') 拿工具清单，
// 所以这里**必须延迟 require agent.js**（放进函数里），否则循环引用会拿到半成品。

const fs = require('node:fs')
const path = require('node:path')
const { SHARED, ROOT } = require('../lib')

const STATE_FILE = path.join(SHARED, 'agent-task.json')

// 同时只跑一件：两个执行器改同一个仓库会把文件搞乱。
// 和 dsh_task 一样的约束，但这个是我们自己控的。
let busy = false

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'agent_task',
      description:
        '把一整件复杂活儿交给执行器去做（能读写文件、跑命令、改代码，多步骤）。' +
        '适合「做一件事需要好几步」的活；开网页、点按钮、读文件这种一步能完成的直接用别的工具更快。' +
        'mode=continue 接着上一次那件事继续。' +
        '同一时间只能跑一件事，正在跑的时候再叫会被拒绝。',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', description: '任务描述；continue 时写这次要接着做什么' },
          mode: {
            type: 'string',
            enum: ['new', 'continue'],
            description: 'new=新任务（默认），continue=接着上次 continue 的那个任务',
          },
          cwd: { type: 'string', description: '工作目录，不填就用 her-workspace' },
          max_steps: { type: 'number', description: '最多跑多少步，默认 40' },
          budget_yuan: { type: 'number', description: '最多花多少钱（元），默认 2' },
        },
        required: ['task'],
      },
    },
  },
]

function readLast() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
  } catch (_) {
    return null
  }
}

function writeLast(obj) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(obj, null, 1), 'utf8')
  } catch (_) {}
}

async function runAgentTool(args, ctx = {}) {
  const task = String(args?.task || '').trim()
  if (!task) return '要让它做什么？'
  if (busy) return '执行器正忙着一件别的事，等它做完再说——两个执行器同时改文件会把仓库搞乱。'

  const mode = String(args?.mode || 'new').toLowerCase()
  const last = readLast()
  const userRequest = String(ctx?.userText || '').slice(0, 2000)

  busy = true
  const t0 = Date.now()
  try {
    // 延迟 require，避开 agent.js ↔ tools/index.js 的循环引用
    const { runTask } = require('../agent')

    const opts = {
      maxSteps: Number(args?.max_steps) > 0 ? Number(args.max_steps) : undefined,
      budget: Number(args?.budget_yuan) > 0 ? Number(args.budget_yuan) : undefined,
      cwd: String(args?.cwd || '').trim() || undefined,
      userRequest,
    }

    let res
    if (mode === 'continue' && last?.id) {
      // 接着上次那件事：把新要求追加到同一个任务状态里
      const { TaskState } = require('../agent')
      const st = TaskState.load(last.id)
      if (!st) return `找不到上次的任务 ${last.id}，可能被清掉了。`
      st.messages.push({ role: 'user', content: task })
      st.done = false
      st.completed = false
      st.verification = 'unverified'
      st.reason = null
      st.result = null
      st.save()
      res = await runTask({ resumeOf: st, ...opts })
    } else {
      res = await runTask({ task, ...opts })
    }

    writeLast({ id: res.id, at: new Date().toISOString(), ok: res.ok })
    const sec = ((Date.now() - t0) / 1000).toFixed(1)
    const cost = res.cost > 0 ? `，花费 ${res.cost.toFixed(3)} 元` : '，本地模型不计费'
    const head = res.ok ? '做完了' : '没做完'
    return `${head}（${res.steps} 步，${sec} 秒${cost}），任务号 ${res.id}。\n\n` +
      String(res.text || '（没有给出结论）').slice(0, 2500)
  } catch (e) {
    return '执行器出错：' + (e.message || String(e)).slice(0, 200)
  } finally {
    busy = false
  }
}

module.exports = { AGENT_TOOLS, runAgentTool }
