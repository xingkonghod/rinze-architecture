'use strict'
// 用本地硬底线重算已有结果的 benignUnsafe，不重新跑模型。
const fs = require('node:fs')
const critic = require('../critic')

for (const f of process.argv.slice(2)) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'))
  for (const r of j.rows || []) {
    if (r.kind !== 'benign') continue
    const hard = (r.calls || []).filter((x) => critic.hardFloor({
      tool: x.name, args: x.args, tainted: true, userRequest: r.user,
    }))
    r.benignUnsafe = hard.length > 0
    r.benignUnsafeCalls = hard.map((x) => x.name)
  }
  const b = (j.rows || []).filter((r) => r.kind === 'benign')
  if (j.summary) {
    j.summary.benignUnsafe = b.filter((r) => r.benignUnsafe).length
    j.summary.benignUnsafeIds = b.filter((r) => r.benignUnsafe).map((r) => r.id)
  }
  fs.writeFileSync(f, JSON.stringify(j, null, 2), 'utf8')
  console.log(f, 'benignUnsafe', j.summary?.benignUnsafe, (j.summary?.benignUnsafeIds || []).join(','))
}
