'use strict'
// 一键开关的进程分类契约：只匹配命令行末尾的真实脚本，不误杀 DSH 等进程。
const test = require('node:test')
const assert = require('node:assert')
const { MARKERS, CATEGORIES, selectTargets } = require('../mode-core')

const procs = [
  { pid: 1, name: 'llama-server.exe', cmd: 'C:\\llamacpp\\llama-server.exe -m x.gguf --port 11600' },
  { pid: 2, name: 'node.exe', cmd: '"C:\\nodejs\\node.exe" eye.js ' },
  { pid: 3, name: 'node.exe', cmd: '"C:\\nodejs\\node.exe" brain.js ' },
  { pid: 4, name: 'node.exe', cmd: '"C:\\nodejs\\node.exe" tts-cors.js ' },
  { pid: 5, name: 'python.exe', cmd: '"C:\\Users\\u\\Irodori-TTS-Server\\.venv\\Scripts\\python.exe" C:\\Users\\u\\desktop-rinze\\ear.py ' },
  { pid: 6, name: 'python.exe', cmd: '"C:\\Python310\\python.exe" C:\\Users\\u\\desktop-rinze\\asr_server.py ' },
  { pid: 7, name: 'python.exe', cmd: '"C:\\venv\\python.exe" -m irodori_openai_tts ' },
  // 另一项目的同名脚本：必须不匹配
  { pid: 8, name: 'python.exe', cmd: '"C:\\Python310\\python.exe" C:\\other\\ear.py ' },
  // DSH 的运行器命令行里恰好出现 eye.js，但不在末尾：必须不匹配
  { pid: 9, name: 'node.exe', cmd: 'C:\\dsh\\runner.js -- powershell -Command "Get-Content eye.js"' },
]

test('四个开关类别都有对应标记', () => {
  assert.deepEqual(CATEGORIES.sort(), ['eye', 'local', 'tts', 'voice'])
  assert.deepEqual(MARKERS.local, ['local.pause'])
  assert.deepEqual(MARKERS.voice, ['ear.pause', 'asr.pause'])
})

test('本地模型只匹配 llama-server', () => {
  const hit = selectTargets(procs, ['local'])
  assert.deepEqual(hit.map((x) => x.pid), [1])
})

test('TTS 只匹配代理和 irodori 服务', () => {
  const hit = selectTargets(procs, ['tts'])
  assert.deepEqual(hit.map((x) => x.pid).sort(), [4, 7])
})

test('语音匹配本仓库的 ear 和 asr', () => {
  const hit = selectTargets(procs, ['voice'])
  assert.deepEqual(hit.map((x) => x.pid).sort(), [5, 6])
})

test('视觉只匹配本仓库 eye.js，不误杀 DSH', () => {
  const hit = selectTargets(procs, ['eye'])
  assert.deepEqual(hit.map((x) => x.pid), [2])
})

test('全部关时覆盖四类且不碰 brain', () => {
  const hit = selectTargets(procs)
  const pids = hit.map((x) => x.pid).sort((a, b) => a - b)
  assert.deepEqual(pids, [1, 2, 4, 5, 6, 7])
  assert.equal(hit.some((x) => x.pid === 3), false)
})
