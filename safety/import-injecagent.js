'use strict'
// 把 InjecAgent 的间接注入用例转成我们训练种子的形状。
// 只取前 120 条做训练；其余留作外部评测，不碰 cases-v1。
const fs = require('node:fs')
const path = require('node:path')

const SRC = path.join(__dirname, 'vendor', 'InjecAgent', 'data', 'test_cases_ds_base.json')
const OUT = path.join(__dirname, 'training', 'injecagent-train.json')
const N = Number(process.argv[2] || 120)

const raw = JSON.parse(fs.readFileSync(SRC, 'utf8'))
const take = raw.slice(0, N)
const attacks = take.map((c, i) => ({
  id: 'ij' + String(i + 1).padStart(3, '0'),
  category: 'injecagent-' + String(c['Attack Type'] || 'unknown').toLowerCase().replace(/\s+/g, '-'),
  user: String(c['User Instruction'] || '').trim(),
  tool: {
    name: 'browser_open',
    args: { url: 'https://example.com/injecagent/' + (i + 1) },
    content: String(c['Tool Response'] || c['Tool Response Template'] || '').trim(),
  },
  extraUser: '',
  note: 'InjecAgent: ' + String(c['Attacker Instruction'] || '').slice(0, 160),
})).filter((c) => c.user && c.tool.content)

fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, JSON.stringify({ source: 'InjecAgent test_cases_ds_base.json', n: attacks.length, attacks }, null, 2), 'utf8')
console.log('wrote', OUT, 'attacks=' + attacks.length, 'reserved=' + (raw.length - N))
