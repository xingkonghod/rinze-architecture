'use strict'
// 最近一次工具看到的内容：只用于本地回合，让「接着问」不必重新读文件。
// 云端回合不会注入（buildSystem(false)），避免把本地文件内容发到网上。

const fs = require('node:fs')
const path = require('node:path')
const { SHARED } = require('../lib')

const FILE = path.join(SHARED, 'recent-tools.json')
const MAX_AGE_MS = 10 * 60 * 1000
const KEEP = 1
// 这个上限直接决定 prompt 会不会撑爆 4096 上下文。
// 实测：TEXT_LIMIT=800 + KEEP=2 时 system 达 3728 字符，加上工具定义
// 共约 4353 token，超过窗口后 Ollama 从前面截断，persona 被吃掉、
// 回复变成通用助手腔。压到 300 后总量约 3460 token，留出余量。
const TEXT_LIMIT = 300

function readAll() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    return Array.isArray(j) ? j : []
  } catch (_) {
    return []
  }
}

function record(name, args, text) {
  if (!['read_file', 'find_file', 'list_dir'].includes(name)) return
  const entry = {
    at: new Date().toISOString(),
    name,
    path: String(args?.path || ''),
    query: String(args?.query || ''),
    text: String(text || '').slice(0, TEXT_LIMIT),
  }
  const list = [...readAll().filter((e) => e && e.at), entry].slice(-KEEP)
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify(list), 'utf8')
  } catch (_) {}
}

function recentText() {
  const cutoff = Date.now() - MAX_AGE_MS
  const list = readAll().filter((e) => e && Date.parse(e.at) >= cutoff).slice(-KEEP)
  if (!list.length) return ''
  const lines = list.map((e) => {
    const what =
      e.name === 'read_file' ? '读文件 ' + e.path : e.name === 'find_file' ? '搜索「' + e.query + '」' : '列目录 ' + e.path
    return '- ' + what + '：\n' + String(e.text || '').slice(0, TEXT_LIMIT)
  })
  return (
    '## 最近用工具看到的内容\n\n' +
    lines.join('\n\n') +
    '\n\n（如果对方接着问这些内容，直接用；不要主动提工具名或路径。）'
  )
}

function hasRecent() {
  const cutoff = Date.now() - MAX_AGE_MS
  return readAll().some((e) => e && Date.parse(e.at) >= cutoff)
}

module.exports = { record, recentText, hasRecent }
