'use strict'
// 一键开关的纯逻辑：把进程快照分类成要停的目标。不读盘、不杀进程，方便单测。
// 进程名匹配必须锚定在命令行末尾，避免把 DSH 之类只是命令行里恰好带脚本名的进程误杀。

const MARKERS = {
  local: ['local.pause'],
  tts: ['tts.pause'],
  voice: ['ear.pause', 'asr.pause'],
  eye: ['eye.pause'],
}

const CATEGORIES = Object.keys(MARKERS)

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isNodeScript(p, script) {
  if (!/^node(\.exe)?$/i.test(p.name || '')) return false
  // node.exe 后面必须直接跟脚本（可带路径），不能隔着 runner.js 和别的参数。
  const re = new RegExp('node(?:\\.exe)?"?\\s+(?:[^\\s"]*[\\\\/])?' + escapeRe(script) + '"?\\s*$', 'i')
  return re.test(String(p.cmd || ''))
}

function isPythonScript(p, script) {
  if (!/^python(\.exe)?$/i.test(p.name || '')) return false
  const re = new RegExp('desktop-rinze[\\\\/]' + escapeRe(script) + '"?\\s*$', 'i')
  return re.test(String(p.cmd || ''))
}

function matches(category, p) {
  const name = String(p.name || '')
  switch (category) {
    case 'local':
      return /^llama-server\.exe$/i.test(name)
    case 'tts':
      return isNodeScript(p, 'tts-cors.js') || /irodori_openai_tts/i.test(String(p.cmd || ''))
    case 'voice':
      return isPythonScript(p, 'ear.py') || isPythonScript(p, 'asr_server.py')
    case 'eye':
      return isNodeScript(p, 'eye.js')
    default:
      return false
  }
}

// processes: [{ pid, name, cmd }]；categories 省略表示全部。
function selectTargets(processes, categories = CATEGORIES) {
  const out = []
  const seen = new Set()
  for (const category of categories) {
    for (const p of processes || []) {
      if (!p || seen.has(p.pid)) continue
      if (!matches(category, p)) continue
      seen.add(p.pid)
      out.push({ pid: p.pid, name: p.name, cmd: p.cmd, category })
    }
  }
  return out
}

module.exports = { MARKERS, CATEGORIES, selectTargets, isNodeScript, isPythonScript }
