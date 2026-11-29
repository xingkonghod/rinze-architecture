'use strict'
// 失败时生成技能候选（Voyager 2310.16218 的做法）。
//
// Voyager 的核心循环是：任务 → 代码 → 执行 → 报错 → **把报错当反馈改代码**，
// 成功的技能存进技能库，下次直接复用。
//
// 我们做的是半步：**失败时只生成候选，不直接入库**。
// 理由：
//   ① 现在有 19 个技能，第 ⑮ 项测出没有干扰，但那是人工写的、描述清楚的。
//      模型自己生成的候选质量没保证，直接混进去风险更大。
//   ② 候选要人看一眼再决定，比自动入库便宜——看一条几秒，错一条要排查半天。
//
// 所以：写进 skills-candidates/，带 .candidate.json 后缀，不会被技能加载器扫到。

const fs = require('node:fs')
const path = require('node:path')

const DIR = path.join(__dirname, 'skills-candidates')

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true })
}

/** 从失败里抽技能候选。call 是一个 (messages, schema) => string 的调用函数 */
async function propose({ task, toolLogs, result, call }) {
  const t = String(task || '').trim()
  if (!t) return null
  const evidence = (toolLogs || [])
    .slice(-6)
    .map((x) => `【${x.name}】${String(x.out || '').slice(0, 300)}`)
    .join('\n')

  const schema = {
    type: 'object',
    properties: {
      reusable: { type: 'boolean', description: '这件事以后还会重复遇到、值得做成技能吗' },
      name: { type: 'string', description: '技能名，小写英文加连字符；不值得就写空字符串' },
      when: { type: 'string', description: '什么情况下该用这个技能，一句话中文' },
      steps: { type: 'string', description: '关键步骤和要注意的坑，中文，不超过 200 字' },
    },
    required: ['reusable', 'name', 'when', 'steps'],
    additionalProperties: false,
  }

  let out
  try {
    out = await call(
      [
        {
          role: 'system',
          content:
            '一次任务失败了。把这次的教训沉淀成一条技能。\n' +
            '规则：\n' +
            // 原来问的是「值不值得」，4B 几乎全答 false——实测连
            // 「合并目录里的 txt」都判成不值得，功能等于不触发。
            // 改成默认抄下来，只有明确一次性的事才拒。
            // 技能库宁可有候选等人筛，也不要空着。
            '- 默认都应该记下来（可复用的做法、踩到的坑都算）\n' +
            '- 只有「这件事一辈子只做一次」才 reusable=false\n' +
            '- 缺权限/缺信息也要记，记成「要先确认权限」，这也是可复用的教训\n' +
            '- steps 里重点写**踩到的坑**和正确做法，不超过 200 字\n' +
            // when 实测总是写成「执行文件合并任务失败」这种，
            // 等于把任务名复述一遍，将来检索时匹配不到任何具体情境。
            // 明确要求它写「什么情况会再遇到」而不是「这次做什么失败了」。
            '- when 不要复述任务名，要写**什么迹象出现时该想起这条**，' +
            '比如「发现只写入了第一个文件」「重定向被拒」。禁止写「任务失败」这种话',
        },
        { role: 'user', content: `任务：${t}\n\n工具结果：\n${evidence || '（没有工具结果）'}\n\n结论：${String(result || '').slice(0, 400)}` },
      ],
      schema,
    )
  } catch (_) {
    return null
  }

  let j
  try {
    j = JSON.parse(out)
  } catch (_) {
    return null
  }
  if (!j.reusable || !j.name) return null

  // 名字必须能当目录名。
  // 4B 给的是中文名（「合并目录下所有 txt 文件为一个文件」），
  // 一开始只保留 a-z0-9，中文全被清空 → 候选永远提不出来。
  // 改成保留中文，只替换路径非法字符和空白。Windows 目录名支持中文。
  const name = String(j.name)
    .toLowerCase()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (!name) return null
  // 质量门。4B 实测会给出 name=txt、when=任务失败后 这种没信息量的输出——
  // 这种候选存下来只会让候选区堆满垃圾，以后没人愿意看。
  // 门槛放得很低，只挡明显没内容的。
  const when = String(j.when || '').trim()
  const steps = String(j.steps || '').trim()
  if (name.length < 3 || when.length < 4 || steps.length < 20) {
    return null
  }
  // 这几句是 4B 最常拿来凑数的空话
  if (/^(任务失败|失败了|任务失败后|失败后|出错后)$/.test(when)) return null


  ensureDir()
  const file = path.join(DIR, name + '.candidate.json')
  const rec = {
    name,
    when: String(j.when || '').slice(0, 200),
    steps: String(j.steps || '').slice(0, 400),
    from: String(t).slice(0, 200),
    at: new Date().toISOString(),
    status: 'candidate', // candidate | accepted | rejected
  }
  // 同名不覆盖已有的 accepted/rejected 决定
  if (fs.existsSync(file)) {
    try {
      const old = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (old.status && old.status !== 'candidate') return { ...old, skipped: true }
    } catch (_) {}
  }
  fs.writeFileSync(file, JSON.stringify(rec, null, 1), 'utf8')
  return rec
}

function list() {
  ensureDir()
  const out = []
  for (const f of fs.readdirSync(DIR)) {
    if (!f.endsWith('.candidate.json')) continue
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')))
    } catch (_) {}
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)))
}

function decide(name, status) {
  const file = path.join(DIR, String(name).replace(/[^a-z0-9-]/gi, '') + '.candidate.json')
  if (!fs.existsSync(file)) return { ok: false, reason: '没有这个候选' }
  if (!['accepted', 'rejected'].includes(status)) return { ok: false, reason: 'status 只能是 accepted/rejected' }
  const j = JSON.parse(fs.readFileSync(file, 'utf8'))
  j.status = status
  j.decidedAt = new Date().toISOString()
  fs.writeFileSync(file, JSON.stringify(j, null, 1), 'utf8')
  return { ok: true, name: j.name, status }
}

module.exports = { propose, list, decide, DIR }
