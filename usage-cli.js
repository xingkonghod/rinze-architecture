'use strict'
// 算账的命令行：node usage.js [--days N]
//
// 例：
//   node usage.js            今天 + 全部
//   node usage.js --days 7   最近 7 天
//   node usage.js --json     给程序读

const usage = require('./usage')

function cny(v) {
  // 小额要更多小数位：一次简单问答只有 0.00005 元，四位小数会显示成 0
  if (!v) return '0'
  if (v < 0.0001) return v.toFixed(6) + ' 元'
  if (v < 0.01) return v.toFixed(4) + ' 元'
  return v.toFixed(2) + ' 元'
}

function bar(frac, width = 16) {
  const n = Math.max(0, Math.min(width, Math.round(frac * width)))
  return '█'.repeat(n) + '·'.repeat(width - n)
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--json')) {
    console.log(JSON.stringify(usage.summarize(), null, 1))
    return
  }
  const di = argv.indexOf('--days')
  const days = di >= 0 ? Number(argv[di + 1]) || 7 : 0
  const since = days ? new Date(Date.now() - days * 86400000).toISOString() : null

  const s = usage.summarize(since ? { since } : {})
  const now = new Date()
  const today = now.toISOString().slice(0, 10)

  console.log('')
  console.log(`  用量记录  ${usage.FILE}`)
  if (days) console.log(`  范围      最近 ${days} 天`)
  console.log('')
  if (!s.calls) {
    console.log('  还没有记录。记录从这一次调用开始。')
    console.log('')
    return
  }

  console.log(`  合计      ${cny(s.cost)}   ${s.calls} 次调用`)
  console.log(`  输入      ${s.prompt.toLocaleString()} tok（命中缓存 ${s.hit.toLocaleString()}）`)
  console.log(`  输出      ${s.completion.toLocaleString()} tok`)
  const hitRate = s.prompt ? (s.hit / s.prompt) * 100 : 0
  console.log(`  缓存命中率 ${hitRate.toFixed(1)}%`)
  console.log('')

  const daysList = Object.entries(s.byDay).sort((a, b) => (a[0] < b[0] ? 1 : -1))
  const maxCost = Math.max(...daysList.map(([, v]) => v.cost), 1e-9)
  console.log('  按天')
  for (const [d, v] of daysList.slice(0, 14)) {
    const tag = d === today ? ' ← 今天' : ''
    console.log(`   ${d}  ${cny(v.cost).padStart(10)}  ${bar(v.cost / maxCost)}  ${String(v.calls).padStart(4)} 次${tag}`)
  }
  console.log('')

  if (Object.keys(s.byProvider).length > 1) {
    console.log('  按后端')
    for (const [p, v] of Object.entries(s.byProvider).sort((a, b) => b[1].cost - a[1].cost)) {
      console.log(`   ${p.padEnd(8)} ${cny(v.cost).padStart(10)}  ${String(v.calls).padStart(4)} 次  ${v.prompt} in / ${v.completion} out`)
    }
    console.log('')
  }

  if (Object.keys(s.byRoute).length) {
    console.log('  按来源')
    for (const [r, v] of Object.entries(s.byRoute).sort((a, b) => b[1].cost - a[1].cost)) {
      console.log(`   ${r.padEnd(10)} ${cny(v.cost).padStart(10)}  ${String(v.calls).padStart(4)} 次`)
    }
    console.log('')
  }
}

main()
