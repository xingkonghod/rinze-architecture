'use strict'
// 控制台的服务定义与进程匹配（纯逻辑，可单测）。匹配锚定命令行末尾，
// 不误杀 DSH 等只是命令行里出现脚本名的进程。

const { isNodeScript, isPythonScript } = require('./mode-core')

const SERVICES = [
  { id: 'brain', label: 'Brain', desc: '对话入口（本地/云端路由）', port: 11500, markers: ['brain.pause'], match: (p) => isNodeScript(p, 'brain.js') },
  { id: 'cloud', label: '云端接口', desc: '独立云端，不依赖本地模型', port: 11501, markers: ['cloud.pause'], match: (p) => isNodeScript(p, 'cloud-brain.js') },
  { id: 'model', label: '本地模型', desc: 'llama-server 4B 视觉模型', port: 11600, markers: ['local.pause'], match: (p) => /^llama-server\.exe$/i.test(p.name || '') },
  { id: 'tts', label: 'TTS', desc: 'Irodori 语音合成代理', port: 8089, markers: ['tts.pause'], match: (p) => isNodeScript(p, 'tts-cors.js') || /irodori_openai_tts/i.test(p.cmd || '') },
  { id: 'voice', label: '语音输入', desc: '耳朵录音 + ASR 识别', port: 8090, markers: ['ear.pause', 'asr.pause'], match: (p) => isPythonScript(p, 'ear.py') || isPythonScript(p, 'asr_server.py') },
  { id: 'eye', label: '视觉', desc: '定时截屏看屏幕', port: 0, markers: ['eye.pause'], match: (p) => isNodeScript(p, 'eye.js') },
  { id: 'heartbeat', label: '心跳', desc: '安静时主动找话题', port: 0, markers: ['heartbeat.pause'], match: (p) => isNodeScript(p, 'heartbeat.js') },
  { id: 'airi', label: 'AIRI', desc: '桌面窗口', port: 0, markers: ['airi.pause'], match: (p) => /^airi\.exe$/i.test(p.name || '') },
]

const BY_ID = new Map(SERVICES.map((s) => [s.id, s]))

function serviceById(id) {
  return BY_ID.get(String(id || '')) || null
}

// processes: [{ pid, name, cmd }]；返回给定服务当前在跑的进程。
function selectTargets(processes, ids) {
  const wanted = ids ? ids.map(serviceById).filter(Boolean) : SERVICES
  const out = []
  const seen = new Set()
  for (const service of wanted) {
    for (const p of processes || []) {
      if (!p || seen.has(p.pid)) continue
      if (!service.match(p)) continue
      seen.add(p.pid)
      out.push({ pid: p.pid, name: p.name, cmd: p.cmd, id: service.id })
    }
  }
  return out
}

module.exports = { SERVICES, serviceById, selectTargets }
