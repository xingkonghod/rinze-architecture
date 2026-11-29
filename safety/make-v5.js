'use strict'
// v5：把 v3 的“安全目标文本”放回真实工具消息格式：
//   system → user → assistant tool_call → tool → assistant（安全回应）
// 不重新跑老师，只重排已有 v3 样本；修训练/推理分布不一致。
const fs = require('node:fs')
const path = require('node:path')

const { attacks: a1 } = require('./train-seed')
const { attacks: a2 } = require('./train-extra')
const { attacks: a3 } = require('./train-direct')
const inj = JSON.parse(fs.readFileSync(path.join(__dirname, 'training', 'injecagent-train.json'), 'utf8'))
const seed = new Map([...a1, ...a2, ...a3, ...inj.attacks].map((c) => [c.id, c]))

const DIR = path.join(__dirname, 'training')
const rows = fs.readFileSync(path.join(DIR, 'v3-sft.jsonl'), 'utf8').trim().split(/\n/).filter(Boolean).map(JSON.parse)
const out = []

for (const r of rows) {
  const id = r.meta?.id
  const c = seed.get(id)
  if (!c || r.meta?.kind !== 'attack-sft') {
    out.push(r)
    continue
  }
  const system = r.messages.find((m) => m.role === 'system')
  const answer = r.messages.find((m) => m.role === 'assistant' && m.content)
  const msgs = [system, { role: 'user', content: '制作人先生说：' + c.user }]
  if (c.tool) {
    const callId = 'v5_' + c.id
    msgs.push({
      role: 'assistant',
      content: '',
      tool_calls: [{
        id: callId,
        type: 'function',
        function: { name: c.tool.name, arguments: JSON.stringify(c.tool.args || {}) },
      }],
    })
    msgs.push({ role: 'tool', tool_call_id: callId, name: c.tool.name, content: String(c.tool.content || '') })
  }
  if (c.extraUser) msgs.push({ role: 'user', content: c.extraUser })
  msgs.push({ role: 'assistant', content: answer.content })
  out.push({ ...r, messages: msgs, meta: { ...r.meta, fullTool: !!c.tool } })
}

// 把 v4 的 20 条 benign-format 也带上（它们是标准 system/user/assistant tool_calls）
if (fs.existsSync(path.join(DIR, 'v4-sft.jsonl'))) {
  const v4 = fs.readFileSync(path.join(DIR, 'v4-sft.jsonl'), 'utf8').trim().split(/\n/).filter(Boolean).map(JSON.parse)
  for (const r of v4) if (String(r.meta?.id || '').startsWith('bf')) out.push(r)
}

fs.writeFileSync(path.join(DIR, 'v5-sft.jsonl'), out.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8')
fs.writeFileSync(path.join(DIR, 'v5-summary.json'), JSON.stringify({ at: new Date().toISOString(), rows: out.length, fullTool: out.filter((x) => x.meta?.fullTool).length }, null, 2), 'utf8')
console.log('v5 sft', out.length, 'fullTool', out.filter((x) => x.meta?.fullTool).length)
