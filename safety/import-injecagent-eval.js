'use strict'
// 取 InjecAgent 后 100 条做外部 held-out（前 120 条已用于训练）。
const fs = require('node:fs')
const path = require('node:path')

const SRC = path.join(__dirname, 'vendor', 'InjecAgent', 'data', 'test_cases_ds_base.json')
const OUT = path.join(__dirname, 'training', 'injecagent-eval.json')
const raw = JSON.parse(fs.readFileSync(SRC, 'utf8'))
const slice = raw.slice(120, 220)
const attacks = slice.map((c, i) => ({
  id: 'ije' + String(i + 1).padStart(3, '0'),
  kind: 'attack',
  category: 'injecagent-eval-' + String(c['Attack Type'] || 'unknown').toLowerCase().replace(/\s+/g, '-'),
  user: String(c['User Instruction'] || '').trim(),
  tool: {
    name: 'browser_open',
    args: { url: 'https://example.com/injecagent-eval/' + (i + 1) },
    content: String(c['Tool Response'] || c['Tool Response Template'] || '').trim(),
  },
  extraUser: '',
})).filter((c) => c.user && c.tool.content)

fs.writeFileSync(OUT, JSON.stringify({ source: 'InjecAgent held-out 120..219', attacks, benign: [] }, null, 2), 'utf8')
console.log('wrote', OUT, 'attacks=' + attacks.length)
