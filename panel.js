'use strict'
// 凛世控制台：本地网页，分项开关 brain / 云端 / 本地模型 / TTS / 语音 / 视觉 / 心跳 / AIRI。
// 只监听 127.0.0.1，零依赖，只用 Node 内置模块。

const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')
const { ROOT, SHARED } = require('./lib')
const { SERVICES, serviceById, selectTargets } = require('./panel-core')

require('./singleton')('panel')

const PORT = Number(process.env.RINZE_PANEL_PORT || 8097)
const PUBLIC = path.join(__dirname, 'panel')
const VENV = path.join(os.homedir(), 'Irodori-TTS-Server', '.venv', 'Scripts', 'python.exe')
const LLAMA = 'C:\\llamacpp\\llama-server.exe'
const AIRI = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'AIRI', 'airi.exe')

function markerPath(name) { return path.join(SHARED, name) }
function readMarkers(service) { return service.markers.some((m) => fs.existsSync(markerPath(m))) }
function writeMarkers(service) {
  fs.mkdirSync(SHARED, { recursive: true })
  for (const m of service.markers) fs.writeFileSync(markerPath(m), new Date().toISOString() + '\n', 'utf8')
}
function clearMarkers(service) {
  for (const m of service.markers) { try { fs.unlinkSync(markerPath(m)) } catch (_) {} }
}

function snapshot() {
  const script = [
    'Get-CimInstance Win32_Process | Where-Object {',
    "  $_.Name -eq 'node.exe' -or $_.Name -eq 'python.exe' -or $_.Name -eq 'llama-server.exe' -or $_.Name -eq 'airi.exe'",
    '} | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress',
  ].join('; ')
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 20000,
  })
  if (!out || !out.trim()) return []
  const raw = JSON.parse(out)
  const list = Array.isArray(raw) ? raw : [raw]
  return list.map((p) => ({ pid: p.ProcessId, name: p.Name, cmd: p.CommandLine || '' }))
}

function portOpen(port) {
  return new Promise((resolve) => {
    if (!port) return resolve(false)
    const net = require('node:net')
    const sock = net.connect({ host: '127.0.0.1', port }, () => { sock.destroy(); resolve(true) })
    sock.on('error', () => resolve(false))
    sock.setTimeout(700, () => { sock.destroy(); resolve(false) })
  })
}

function startProcess(exe, args, cwd) {
  spawn(exe, args, { cwd: cwd || ROOT, detached: true, stdio: 'ignore', windowsHide: true }).unref()
}

function startService(service) {
  switch (service.id) {
    case 'brain':
      startProcess(process.execPath, ['brain.js'])
      return 'brain 启动中'
    case 'cloud':
      startProcess(process.execPath, ['cloud-brain.js'])
      return '云端接口启动中（:11501）'
    case 'model':
      if (!fs.existsSync(LLAMA)) return '找不到 llama-server'
      startProcess(LLAMA, [
        '-m', 'C:\\llamacpp\\models\\Qwen3-VL-4B-Q4_K_M.gguf',
        '--mmproj', 'C:\\llamacpp\\models\\mmproj-Q8_0.gguf',
        '--mmproj-offload',
        '-ngl', '99', '-c', '6144', '-b', '2048', '-ub', '1024',
        '-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0',
        '--jinja', '-np', '1', '--metrics',
        '--host', '127.0.0.1', '--port', '11600', '--no-warmup',
      ], 'C:\\llamacpp')
      return '本地模型启动中（约 40 秒）'
    case 'tts':
      startProcess(process.execPath, ['tts-cors.js'])
      return 'TTS 代理启动中'
    case 'voice':
      if (!fs.existsSync(VENV)) return '找不到 Irodori venv'
      startProcess(VENV, ['asr_server.py'])
      setTimeout(() => { try { startProcess(VENV, ['ear.py']) } catch (_) {} }, 1200)
      return '语音启动中（先 ASR，再耳朵）'
    case 'eye':
      startProcess(process.execPath, ['eye.js'])
      return '视觉启动中'
    case 'heartbeat':
      startProcess(process.execPath, ['heartbeat.js'])
      return '心跳启动中'
    case 'airi':
      if (!fs.existsSync(AIRI)) return '找不到 AIRI'
      startProcess(AIRI, [])
      return 'AIRI 启动中'
    default:
      return '未知服务'
  }
}

function stopTargets(targets) {
  const done = []
  for (const t of targets) {
    try { process.kill(t.pid); done.push(t.pid) } catch (_) {}
  }
  return done
}

async function status() {
  let procs = []
  try { procs = snapshot() } catch (_) {}
  const targets = selectTargets(procs)
  const out = []
  for (const s of SERVICES) {
    out.push({
      id: s.id, label: s.label, desc: s.desc, port: s.port,
      running: targets.some((t) => t.id === s.id),
      paused: readMarkers(s),
      up: s.port ? await portOpen(s.port) : false,
    })
  }
  return { at: new Date().toISOString(), services: out, cloudUrl: 'http://127.0.0.1:11501/v1' }
}

function send(res, code, type, body) {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(body)
}

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && STATIC[req.url]) {
      const [file, type] = STATIC[req.url]
      try { return send(res, 200, type, fs.readFileSync(path.join(PUBLIC, file))) } catch (_) { return send(res, 404, 'text/plain', 'missing') }
    }
    if (req.method === 'GET' && req.url === '/api/status') {
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(await status()))
    }
    if (req.method === 'POST' && req.url === '/api/toggle') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch (_) {}
      const service = serviceById(body.id)
      if (!service) return send(res, 400, 'application/json', JSON.stringify({ error: '未知服务' }))
      const on = body.on === true
      if (on) {
        clearMarkers(service)
        const running = selectTargets(snapshot(), [service.id])
        const message = running.length ? '已在运行' : startService(service)
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, message, status: await status() }))
      }
      writeMarkers(service)
      const stopped = stopTargets(selectTargets(snapshot(), [service.id]))
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, message: '已停止 ' + stopped.length + ' 个进程', status: await status() }))
    }
    return send(res, 404, 'text/plain', 'not found')
  } catch (e) {
    return send(res, 500, 'application/json', JSON.stringify({ error: String(e && e.message ? e.message : e) }))
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log('[panel] http://127.0.0.1:' + PORT + '/')
})
