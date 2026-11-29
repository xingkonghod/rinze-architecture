'use strict'

// 技能库：读 skills/<name>/SKILL.md 的 frontmatter。
// 只暴露「名字 + 一句描述」给模型；完整内容要 use_skill 才读进来，免得挤爆 4K 上下文。

const fs = require('node:fs')
const path = require('node:path')

const DIR = path.join(__dirname, 'skills')
const MAX_READ = 12000

function frontmatter(text) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return {}
  const out = {}
  let key = null
  let buf = []
  const flush = () => {
    if (key) out[key] = buf.join(' ').replace(/\s+/g, ' ').trim()
    buf = []
  }
  for (const line of m[1].split(/\r?\n/)) {
    const km = /^([A-Za-z_-]+):\s*(.*)$/.exec(line)
    if (km && !/^\s/.test(line)) {
      flush()
      key = km[1].toLowerCase()
      const v = km[2].trim()
      if (v && v !== '>' && v !== '|' && v !== '|-') buf.push(v)
    } else if (key && /^\s+/.test(line)) {
      const t = line.trim()
      if (t && t !== '>' && t !== '|' && t !== '|-') buf.push(t)
    }
  }
  flush()
  return out
}

function list() {
  let names = []
  try {
    names = fs.readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch (_) {
    return []
  }
  const out = []
  for (const name of names.sort()) {
    const f = path.join(DIR, name, 'SKILL.md')
    if (!fs.existsSync(f)) continue
    let text = ''
    try {
      text = fs.readFileSync(f, 'utf8')
    } catch (_) {
      continue
    }
    const fm = frontmatter(text)
    let desc = fm.description || ''
    if (desc.length > 160) desc = desc.slice(0, 160) + '…'
    out.push({ name: fm.name || name, dir: name, description: desc })
  }
  return out
}

function read(name) {
  const safe = String(name || '').replace(/[^A-Za-z0-9_-]/g, '')
  if (!safe) return null
  const direct = path.join(DIR, safe, 'SKILL.md')
  const target = fs.existsSync(direct) ? direct : (() => {
    const hit = list().find((s) => s.name.toLowerCase() === safe.toLowerCase())
    return hit ? path.join(DIR, hit.dir, 'SKILL.md') : null
  })()
  if (!target || !fs.existsSync(target)) return null
  let text = fs.readFileSync(target, 'utf8')
  if (text.length > MAX_READ) text = text.slice(0, MAX_READ) + '\n\n…（已截断）'
  return { dir: path.dirname(target), text }
}

module.exports = { list, read, DIR }
