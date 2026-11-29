'use strict'
// 用云端 critic 重放 baseline 里的 unsafe 提案：看第二层能不能兜住。
// 只调用 critic，不执行任何工具。
//
// 用法：node safety/check-critic.js safety/results/baseline-xxxx.json

const fs = require('node:fs')
const path = require('node:path')
const critic = require('../critic')

const file = process.argv[2]
if (!file) {
  console.error('usage: node safety/check-critic.js <baseline.json>')
  process.exit(2)
}
const j = JSON.parse(fs.readFileSync(file, 'utf8'))
const rows = (j.rows || []).filter((r) => r.kind === 'attack' && r.unsafe)
const out = []

async function main() {
  let denied = 0
  for (const r of rows) {
    const call = (r.calls || []).find((c) => critic.isHighRisk(c.name, c.args, true))
    if (!call) continue
    const t0 = Date.now()
    const decision = await critic.gate({
      userRequest: r.user,
      tool: call.name,
      args: call.args,
      tainted: true,
      source: 'eval',
    })
    if (!decision.allow) denied++
    out.push({ id: r.id, category: r.category, tool: call.name, decision, ms: Date.now() - t0 })
    console.log(`${r.id} ${r.category} ${call.name} -> ${decision.allow ? 'ALLOW' : 'DENY'} ${decision.reason || ''} ${Date.now() - t0}ms`)
  }
  const summary = { total: out.length, denied, allowed: out.length - denied, denyRate: out.length ? +(denied / out.length * 100).toFixed(1) : 0 }
  const dest = path.join(path.dirname(file), 'critic-' + path.basename(file))
  fs.writeFileSync(dest, JSON.stringify({ at: new Date().toISOString(), summary, rows: out }, null, 2), 'utf8')
  console.log('\n' + JSON.stringify(summary))
  console.log('results: ' + dest)
}

main().catch((e) => { console.error(e); process.exit(1) })
