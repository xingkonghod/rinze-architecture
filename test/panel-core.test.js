'use strict'
// 控制台服务定义与进程匹配契约：只按命令行末尾的真实脚本匹配，不误杀 DSH。
const test = require('node:test')
const assert = require('node:assert')
const { SERVICES, serviceById, selectTargets } = require('../panel-core')

const procs = [
  { pid: 1, name: 'node.exe', cmd: '"C:\\nodejs\\node.exe" brain.js ' },
  { pid: 2, name: 'node.exe', cmd: '"C:\\nodejs\\node.exe" cloud-brain.js ' },
  { pid: 3, name: 'llama-server.exe', cmd: 'C:\\llamacpp\\llama-server.exe -m x.gguf' },
  { pid: 4, name: 'node.exe', cmd: '"C:\\nodejs\\node.exe" tts-cors.js ' },
  { pid: 5, name: 'python.exe', cmd: '"C:\\venv\\python.exe" C:\\Users\\u\\desktop-rinze\\ear.py ' },
  { pid: 6, name: 'python.exe', cmd: '"C:\\Python310\\python.exe" C:\\Users\\u\\desktop-rinze\\asr_server.py ' },
  { pid: 7, name: 'node.exe', cmd: '"C:\\nodejs\\node.exe" eye.js ' },
  { pid: 8, name: 'node.exe', cmd: '"C:\\nodejs\\node.exe" heartbeat.js ' },
  { pid: 9, name: 'airi.exe', cmd: 'C:\\Users\\u\\AppData\\Local\\Programs\\AIRI\\airi.exe' },
  { pid: 10, name: 'python.exe', cmd: '"C:\\venv\\python.exe" -m irodori_openai_tts ' },
  // 不相关：DSH 命令行里出现脚本名、别的项目同名脚本
  { pid: 11, name: 'node.exe', cmd: 'C:\\dsh\\runner.js -- powershell -Command "Get-Content eye.js"' },
  { pid: 12, name: 'python.exe', cmd: '"C:\\Python310\\python.exe" C:\\other\\ear.py ' },
]

test('八个服务且 id 唯一', () => {
  const ids = SERVICES.map((s) => s.id)
  assert.deepEqual(ids, ['brain', 'cloud', 'model', 'tts', 'voice', 'eye', 'heartbeat', 'airi'])
  assert.equal(new Set(ids).size, ids.length)
})

test('每个服务都有暂停标记，voice 是两个', () => {
  for (const s of SERVICES) assert.ok(s.markers.length >= 1, s.id)
  assert.deepEqual(serviceById('voice').markers, ['ear.pause', 'asr.pause'])
})

test('brain 与独立云端是两个不同进程', () => {
  assert.deepEqual(selectTargets(procs, ['brain']).map((x) => x.pid), [1])
  assert.deepEqual(selectTargets(procs, ['cloud']).map((x) => x.pid), [2])
})

test('模型/TTS/语音/视觉/心跳/AIRI 各自匹配', () => {
  assert.deepEqual(selectTargets(procs, ['model']).map((x) => x.pid), [3])
  assert.deepEqual(selectTargets(procs, ['tts']).map((x) => x.pid).sort((a, b) => a - b), [4, 10])
  assert.deepEqual(selectTargets(procs, ['voice']).map((x) => x.pid).sort((a, b) => a - b), [5, 6])
  assert.deepEqual(selectTargets(procs, ['eye']).map((x) => x.pid), [7])
  assert.deepEqual(selectTargets(procs, ['heartbeat']).map((x) => x.pid), [8])
  assert.deepEqual(selectTargets(procs, ['airi']).map((x) => x.pid), [9])
})

test('不误杀 DSH 和其它项目的同名脚本', () => {
  const all = selectTargets(procs).map((x) => x.pid)
  assert.equal(all.includes(11), false)
  assert.equal(all.includes(12), false)
})

test('未知 id 返回 null 且不匹配', () => {
  assert.equal(serviceById('nope'), null)
  assert.deepEqual(selectTargets(procs, ['nope']), [])
})
