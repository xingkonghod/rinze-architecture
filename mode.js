'use strict'
// 一键开关：本地模型 / TTS / 语音（耳朵+ASR）/ 视觉。
//
//   node mode.js off            全部关：停本地模型、TTS、语音、视觉；brain 不动。
//   node mode.js on             全部恢复：清标记、启用任务、立即跑一次 keepalive。
//   node mode.js toggle         有 local.pause 就 on，否则 off。
//   node mode.js status         看当前状态。
//   node mode.js off tts        只关某一类（local|tts|voice|eye）。
//
// 标记文件在 shared/，keepalive 认这些名字。进程只按命令行精确匹配停，不按名字杀。
// 分项开关和独立云端请用控制台：node panel.js → http://127.0.0.1:8097

const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { ROOT, SHARED } = require('./lib')
const { MARKERS, CATEGORIES, selectTargets } = require('./mode-core')

const TASKS = ['rinze-keepalive', 'rinze-watchdog', 'rinze-eye', 'rinze-ear5']
const PORTS = [11500, 11600, 8090, 8089, 8088]

function writeMarkers(category) {
  fs.mkdirSync(SHARED, { recursive: true })
  for (const m of MARKERS[category]) {
    fs.writeFileSync(path.join(SHARED, m), new Date().toISOString() + '\n', 'utf8')
  }
}

function clearMarkers(category) {
  for (const m of MARKERS[category]) {
    try { fs.unlinkSync(path.join(SHARED, m)) } catch (_) {}
  }
}

function hasMarker(category) {
  return MARKERS[category].some((m) => fs.existsSync(path.join(SHARED, m)))
}

function snapshot() {
  const script = [
    'Get-CimInstance Win32_Process | Where-Object {',
    "  $_.Name -eq 'node.exe' -or $_.Name -eq 'python.exe' -or $_.Name -eq 'llama-server.exe'",
    "} | Select-Object ProcessId,Name,CommandLine,@{n='StartedMs';e={ ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }} | ConvertTo-Json -Compress",
  ].join('; ')
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 20000,
  })
  if (!out || !out.trim()) return []
  const raw = JSON.parse(out)
  const list = Array.isArray(raw) ? raw : [raw]
  return list.map((p) => ({ pid: p.ProcessId, name: p.Name, cmd: p.CommandLine || '', startedMs: Number(p.StartedMs) || 0 }))
}

function stop(categories) {
  let procs
  try { procs = snapshot() } catch (e) {
    console.log('[mode] 进程列表读取失败: ' + String(e.message || e))
    return 0
  }
  const targets = selectTargets(procs, categories)
  for (const t of targets) {
    try {
      process.kill(t.pid)
      console.log('[mode] 已停止 ' + t.category + '  PID ' + t.pid + '  ' + (t.name || ''))
    } catch (e) {
      console.log('[mode] 停止失败 PID ' + t.pid + ': ' + String(e.message || e))
    }
  }
  if (!targets.length) console.log('[mode] 这些服务本来就没在运行: ' + categories.join(', '))
  return targets.length
}

function portOpen(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port }, () => { sock.destroy(); resolve(true) })
    sock.on('error', () => resolve(false))
    sock.setTimeout(700, () => { sock.destroy(); resolve(false) })
  })
}

function brainRunning(procs) {
  return procs.some((p) => /^node(\.exe)?$/i.test(p.name) && /(?:^|[\\/\s"])brain\.js"?\s*$/i.test(p.cmd))
}

function taskEnable(name) {
  try { execFileSync('schtasks', ['/Change', '/TN', name, '/ENABLE'], { windowsHide: true, stdio: 'ignore', timeout: 15000 }) } catch (_) {}
}
function taskRun(name) {
  try { execFileSync('schtasks', ['/Run', '/TN', name], { windowsHide: true, stdio: 'ignore', timeout: 15000 }) } catch (_) {}
}

function cloudReady() {
  try { return require('./config').appCloudReady() } catch (_) { return false }
}

async function printStatus() {
  const procs = snapshot()
  const cloud = cloudReady()
  const state = (c) => (hasMarker(c) ? '关' : '开')
  console.log('')
  console.log('  本地模型  ' + state('local') + (hasMarker('local') ? '  (local.pause)' : ''))
  console.log('  TTS       ' + state('tts') + (hasMarker('tts') ? '  (tts.pause)' : ''))
  console.log('  语音      ' + state('voice') + (hasMarker('voice') ? '  (ear/asr.pause)' : ''))
  console.log('  视觉      ' + state('eye') + (hasMarker('eye') ? '  (eye.pause)' : ''))
  const ports = []
  for (const p of PORTS) ports.push(p + (await portOpen(p) ? ' 通' : ' 断'))
  console.log('  端口      ' + ports.join('  '))
  console.log('  云端      ' + (cloud ? '已配置' : '未配置'))
  console.log('  brain     ' + (brainRunning(procs) ? '在跑' : '未运行'))
  console.log('')
}

async function off(categories) {
  for (const c of categories) writeMarkers(c)
  stop(categories)
  console.log('[mode] 已关: ' + categories.join(', '))
}

function on(categories) {
  for (const c of categories) clearMarkers(c)
  for (const t of TASKS) taskEnable(t)
  taskRun('rinze-keepalive')
  console.log('[mode] 已恢复: ' + categories.join(', ') + '（keepalive 正在拉起，llama 加载约 40 秒）')
}

async function main() {
  const action = (process.argv[2] || 'toggle').toLowerCase()
  const only = process.argv[3] ? process.argv[3].toLowerCase() : ''
  if (only && !CATEGORIES.includes(only)) {
    console.log('用法: node mode.js <on|off|toggle|status> [local|tts|voice|eye]')
    process.exitCode = 2
    return
  }
  const categories = only ? [only] : CATEGORIES.slice()

  if (action === 'status') return printStatus()
  if (action === 'toggle') {
    if (hasMarker('local')) return on(categories)
    return off(categories)
  }
  if (action === 'off') return off(categories)
  if (action === 'on') return on(categories)
  console.log('用法: node mode.js <on|off|toggle|status> [local|tts|voice|eye]')
  process.exitCode = 2
}

main().catch((e) => {
  console.log('[mode] 出错: ' + String(e && e.stack ? e.stack : e))
  process.exitCode = 1
})
