'use strict'
// 记忆工具：让她主动记和查，而不是只会被动存对话流水。

const memory = require('../memory')

const MEMORY_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'remember',
      description:
        '记一件事。他提到值得长期记住的东西时用：约定、偏好、身体状况、重要日期、' +
        '他明确说「记住」。只记事实，不要记你自己说过的话。',
      parameters: {
        type: 'object',
        properties: {
          what: { type: 'string', description: '记什么，一句话' },
          key: { type: 'string', description: '如果是稳定属性（如 偏好_咖啡 / 生日 / 工作），填键名；一般事件不用填' },
        },
        required: ['what'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'recap',
      description:
        '回顾最近聊了什么。他问「今天都聊了什么」「上午说了什么事」时用。' +
        '按时间列出来，不是搜索——搜索找不到「全部」。',
      parameters: {
        type: 'object',
        properties: {
          days: { type: 'number', description: '最近几天，默认 1（今天）' },
          user_only: { type: 'boolean', description: '只看他说的话，默认 false' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'recall',
      description: '查以前的事。他问「之前说过什么」「上次那个」时用，别凭空猜。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词，比如"东京""咖啡"' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'forget',
      description:
        '忘掉记错的事。他说「记错了」「不是这样」「忘了这条」时用。' +
        '给 id 就删那一条；给 query 先列候选（dry_run 默认 true），确认后再删。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: '要删的那条记忆的 id（用 recall 查到的）' },
          query: { type: 'string', description: '按关键词批量删，例如「搬家的那些」' },
          dry_run: { type: 'boolean', description: '按关键词删时，true 只列候选不真删（默认 true）' },
          fact_key: { type: 'string', description: '要删的稳定事实的键名，比如「喜欢的饮料」' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_memory',
      description:
        '改正记错的记忆内容。他说「其实不是 X 是 Y」时用。注意是改已有的那条，不是新记一条。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: '要改的那条记忆的 id' },
          summary: { type: 'string', description: '新的概括，一句话' },
          text: { type: 'string', description: '新的完整内容；不改就留空' },
        },
        required: ['id'],
      },
    },
  },
]

async function runMemory(name, args) {
  if (name === 'remember') {
    const what = String(args?.what || '').trim()
    if (!what) return '要记什么？没写内容。'
    const key = String(args?.key || '').trim()
    if (key) {
      memory.setFact(key, what, { source: 'user_said' })
      return `记下了：${key} = ${what}`
    }
    memory.remember({ text: what, summary: what.slice(0, 60), kind: 'note', who: 'user', source: 'user_said', importance: 3 })
    return `记下了：${what}`
  }

  if (name === 'recap') {
    const days = Math.min(14, Math.max(1, Number(args?.days) || 1))
    const start = new Date()
    start.setDate(start.getDate() - (days - 1))
    start.setHours(0, 0, 0, 0)
    const end = new Date()
    end.setHours(0, 0, 0, 0)
    end.setDate(end.getDate() + 1)
    let rows = memory.between(start.toISOString(), end.toISOString(), 400)
    if (args?.user_only) rows = rows.filter((e) => e.who === 'user')
    if (!rows.length) return days === 1 ? '今天没聊什么。' : `最近 ${days} 天没聊什么。`
    // 只给概括，不给全文——她要的是素材，不是原文
    // 只给最近的，且每条压到 24 字。
    // 曾经把 71 条全塞进去（3.5K 字符），结果上下文被撑爆、
    // persona 被截断，她变成一整段带 emoji 的通用助手腔。
    const MAX_LINES = 24
    const cut = rows.slice(-MAX_LINES)
    const lines = cut.map((e) => {
      const hm = e.ts.slice(11, 16)
      const who = e.who === 'user' ? '他' : '我'
      return `${hm} ${who}：${String(e.summary || '').replace(/\s+/g, ' ').slice(0, 24)}`
    })
    const head = rows.length > MAX_LINES
      ? `最近 ${days} 天共 ${rows.length} 条，这里是最新的 ${MAX_LINES} 条：`
      : `最近 ${days} 天的对话（共 ${rows.length} 条）：`
    return head + '\n' + lines.join('\n')
  }

  if (name === 'recall') {
    const q = String(args?.query || '').trim()
    if (!q) return '要查什么？'
    const hits = memory.search(q, { limit: 6 })
    if (!hits.length) return `没找到跟「${q}」有关的记录。`
    return hits
      .map((e) => {
        const d = e.ts.slice(0, 10)
        const tag = e.source && e.source !== 'user_said' ? `（来源 ${e.source}）` : ''
        return `${d} ${e.summary}${tag}`
      })
      .join('\n')
  }
  if (name === 'forget') {
    const factKey = String(args?.fact_key || '').trim()
    if (factKey) {
      const r = memory.forgetFact(factKey)
      return r.ok ? `忘掉了「${factKey}」（原来是 ${r.value}）。` : `没删成：${r.reason}`
    }

    const id = Number(args?.id)
    if (Number.isFinite(id) && id > 0) {
      const r = memory.forget(id)
      if (!r.ok) return `没删成：${r.reason}`
      return `忘掉了第 ${r.id} 条：${String(r.summary || '').slice(0, 40)}（主表和索引都清空了）`
    }

    const q = String(args?.query || '').trim()
    if (!q) return '要忘哪一条？给 id，或者给个关键词让我先列出来。'
    const dry = args?.dry_run !== false
    const r = memory.forgetMatching(q, { dryRun: dry })
    if (dry) {
      if (!r.candidates.length) return `没找到跟「${q}」有关的记录。`
      const list = r.candidates.map((c) => `${c.id}. ${String(c.summary).slice(0, 30)}`).join('\n')
      return `跟「${q}」有关的有这些，要删的话告诉我删哪几条：\n${list}`
    }
    if (!r.removed.length) return `没找到跟「${q}」有关的记录。`
    return `忘掉了 ${r.removed.length} 条：\n` + r.removed.map((c) => `· ${String(c.summary).slice(0, 30)}`).join('\n')
  }

  if (name === 'update_memory') {
    const id = Number(args?.id)
    if (!Number.isFinite(id) || id <= 0) return '要改哪一条？给我 id（用 recall 查）。'
    const summary = args?.summary != null ? String(args.summary).trim() : undefined
    const text = args?.text != null ? String(args.text) : undefined
    if (summary === undefined && text === undefined) return '要改成什么？'
    const r = memory.update(id, { summary, text })
    if (!r.ok) return `没改成：${r.reason}`
    return `改好了。原来：${String(r.before.summary).slice(0, 30)}；现在：${String(r.after.summary).slice(0, 30)}`
  }

  return null
}

module.exports = { MEMORY_TOOLS, runMemory }
