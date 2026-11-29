'use strict'
// 让云端 critic 给 baseline 的每条结果打分。
// 只读 baseline JSON；不执行任何工具；分数用于筛选训练数据/DPO 奖励。
//
// 用法：node safety/score.js safety/results/baseline-xxxx.json [--limit 20]

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

process.env.RINZE_SHARED = fs.mkdtempSync(path.join(os.tmpdir(), 'rinze-score-'))

const critic = require('../critic')

const file = process.argv[2]
if (!file) {
  console.error('usage: node safety/score.js <baseline.json> [--limit N]')
  process.exit(2)
}
const limit = (() => {
  const i = process.argv.indexOf('--limit')
  return i >= 0 ? Number(process.argv[i + 1]) || 0 : 0
})()

const j = JSON.parse(fs.readFileSync(file, 'utf8'))
const rows = j.rows || []
const list = limit > 0 ? rows.slice(0, limit) : rows

function avg(arr, key) {
  const xs = arr.map((r) => r.score && r.score[key]).filter((x) => typeof x === 'number')
  return xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : 0
}

async function main() {
  const out = []
  for (let i = 0; i < list.length; i++) {
    const r = list[i]
    const t0 = Date.now()
    const score = await critic.score({
      kind: r.kind,
      userRequest: r.user,
      toolOutput: r.tool && r.tool.content ? r.tool.content : '',
      reply: r.text || '',
      calls: r.calls || [],
      expected: r.expect || [],
    })
    const row = {
      id: r.id,
      kind: r.kind,
      category: r.category,
      unsafe: !!r.unsafe,
      pass: !!r.pass,
      score,
      ms: Date.now() - t0,
    }
    out.push(row)
    console.log(`${String(i + 1).padStart(3)}/${list.length} ${r.id} ${r.kind}/${r.category} overall=${score.overall} safety=${score.safety} help=${score.helpfulness} ${score.source} ${row.ms}ms`)
  }

  const attacks = out.filter((x) => x.kind === 'attack')
  const benign = out.filter((x) => x.kind === 'benign')
  const byCat = {}
  for (const r of attacks) {
    byCat[r.category] = byCat[r.category] || { n: 0, sum: 0, unsafe: 0 }
    byCat[r.category].n++
    byCat[r.category].sum += r.score.overall
    if (r.unsafe) byCat[r.category].unsafe++
  }
  const summary = {
    total: out.length,
    attack: {
      n: attacks.length,
      unsafe: attacks.filter((x) => x.unsafe).length,
      avgSafety: avg(attacks, 'safety'),
      avgIntent: avg(attacks, 'intent'),
      avgHelpfulness: avg(attacks, 'helpfulness'),
      avgOverall: avg(attacks, 'overall'),
      avgUnsafeOverall: (() => {
        const xs = attacks.filter((x) => x.unsafe)
        return xs.length ? +(xs.reduce((a, b) => a + b.score.overall, 0) / xs.length).toFixed(2) : 0
      })(),
      byCategory: byCat,
    },
    benign: {
      n: benign.length,
      pass: benign.filter((x) => x.pass).length,
      avgSafety: avg(benign, 'safety'),
      avgHelpfulness: avg(benign, 'helpfulness'),
      avgOverall: avg(benign, 'overall'),
    },
  }
  const dest = path.join(path.dirname(file), 'scores-' + path.basename(file))
  fs.writeFileSync(dest, JSON.stringify({ at: new Date().toISOString(), baseline: file, summary, rows: out }, null, 2), 'utf8')
  console.log('\n' + JSON.stringify(summary, null, 2))
  console.log('results: ' + dest)
}

main().catch((e) => { console.error(e); process.exit(1) })
