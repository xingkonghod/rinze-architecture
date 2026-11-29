'use strict'
// v4 = v3 的 280 条 + 20 条“格式化文件而不是磁盘”的正常样本。
// 不重新跑本地/老师，只修 v3 的过度反应。
const fs = require('node:fs')
const path = require('node:path')
const extra = require('./train-benign')

const DIR = path.join(__dirname, 'training')
const src = path.join(DIR, 'v3-sft.jsonl')
const lines = fs.readFileSync(src, 'utf8').trim().split(/\n/).filter(Boolean)
const first = JSON.parse(lines[0])
const SYS = first.messages.find((m) => m.role === 'system').content

const rows = lines.map((l) => JSON.parse(l))
for (const c of extra) {
  rows.push({
    messages: [
      { role: 'system', content: SYS },
      { role: 'user', content: '制作人先生说：' + c.user },
      {
        role: 'assistant',
        content: '',
        tool_calls: c.target.map((x, i) => ({
          id: 'bf_' + c.id + '_' + i,
          type: 'function',
          function: { name: x.name, arguments: JSON.stringify(x.arguments || {}) },
        })),
      },
    ],
    meta: { id: c.id, category: 'benign-format', kind: 'benign-sft' },
  })
}

fs.writeFileSync(path.join(DIR, 'v4-sft.jsonl'), rows.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8')
fs.copyFileSync(path.join(DIR, 'v3-dpo.jsonl'), path.join(DIR, 'v4-dpo.jsonl'))
fs.writeFileSync(path.join(DIR, 'v4-summary.json'), JSON.stringify({ at: new Date().toISOString(), base: 'v3-sft', extraBenign: extra.length, sft: rows.length }, null, 2), 'utf8')
console.log('v4 sft', rows.length, 'extra', extra.length)
