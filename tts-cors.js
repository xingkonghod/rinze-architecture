'use strict'
// Irodori TTS 没有 CORS 头，浏览器的界面（AIRI）发不了请求。
// 这个小代理专门补 CORS：监听 8089，把请求原样转给 8088。
//
//   AIRI 里填 http://127.0.0.1:8089/v1
//
// 只转发这几个需要的路径，别的都拒绝。

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { SHARED } = require('./lib')

// 单实例守卫：重复启动的这份直接退出（见 singleton.js）
require('./singleton')('tts-cors')

const { load } = require('./config')
const cfg = load()
const PORT = cfg.ttsProxyPort

// 合成期间挂个标记，让眼睛（eye.js）先别看屏幕。
// 理由：2026-10-28 实测，llama.cpp（4B 视觉模型）和 Irodori TTS 同开时
// 峰值在 7300-7850 MiB 之间，卡总共 8151——两者抢显存，驱动在这个区间崩过两次。
// 视觉看一眼只要 0.9 秒，TTS 合成一句 3-6 秒，让视觉让路代价很小。
const TTS_BUSY = path.join(SHARED, 'tts.busy')
const busyOn = () => { try { fs.writeFileSync(TTS_BUSY, String(Date.now())) } catch (_) {} }
const busyOff = () => { try { fs.unlinkSync(TTS_BUSY) } catch (_) {} }

const UPSTREAM = cfg.ttsUpstream
const ALLOW = [
  '/v1/audio/speech', '/v1/audio/voices', '/v1/models', '/health',
  // 有的界面把 /v1 自己拼上，所以这两种也一并接受
  '/audio/speech', '/audio/voices', '/models',
]

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-expose-headers': '*',
  'access-control-max-age': '86400',
}

// 把回复文字清洗成「能念的」。
// 云端模型会输出 Markdown，TTS 会把 ** 、#、` 逐个念出来。
function speakable(s) {
  let t = String(s || '')
  t = t.replace(/```[\s\S]*?```/g, '')            // 代码块整段删掉
  t = t.replace(/`([^`]+)`/g, '$1')                // 行内代码保留内容
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, '')       // 图片
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')    // 链接只留文字
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '')         // 标题井号
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1')          // 加粗
  t = t.replace(/\*([^*\n]+)\*/g, '$1')            // 斜体
  t = t.replace(/^\s*[-*+]\s+/gm, '')              // 列表符号
  t = t.replace(/^\s*\d+\.\s+/gm, '')              // 有序列表
  t = t.replace(/^\s*>\s?/gm, '')                  // 引用
  t = t.replace(/^\s*[-*_]{3,}\s*$/gm, '')         // 分隔线
  t = t.replace(/[*_~#`>|]/g, '')                  // 残留符号
  t = t.replace(/\n{3,}/g, '\n\n')
  return t.trim()
}
// ---------------- TTS 冷启动（2026-10-29） ----------------
//
// 为什么需要：Irodori 的模型常驻 GPU 要 3.3 GB。加上 llama 的 4 GB 之后，
// 驱动只剩 200-300 MiB，眼和 AIRI 都开不了（实测：眼要 294 MiB，
// 7658 就顶到 7800 的崩机线附近）。但声音不是每时每刻都要用——
// 所以改成按需启动：8088 不通就拉起来，等它能应答再转发。
//
// 代价：闲置后第一句话多等十几秒（实测 runtime loaded in 16.61s）。
// 换来的是空闲时 3.3 GB 全让给眼睛和 AIRI。
//
// 用 spawn 而不是 exec：这个环境里带管道 stdio 起子进程会失败，
// stdio 必须是 'ignore' 或 'inherit'。
const TTS_SCRIPT = path.join(__dirname, 'tts-run.bat')
let coldStarting = null

function portOpen(port) {
  return new Promise((resolve) => {
    const sock = require('node:net').connect({ host: '127.0.0.1', port }, () => {
      sock.destroy()
      resolve(true)
    })
    sock.on('error', () => resolve(false))
    sock.setTimeout(800, () => {
      sock.destroy()
      resolve(false)
    })
  })
}

async function ensureUpstream(maxWaitMs = 200000) {
  const port = Number(cfg.ttsPort) || 8088
  if (await portOpen(port)) return { ok: true }
  // 已经在启动中就等它，别重复拉第二个实例
  if (coldStarting) return { ok: await coldStarting, cold: true }
  if (!fs.existsSync(TTS_SCRIPT)) return { ok: false, reason: '找不到 tts-run.bat' }

  // 跨进程冷启动锁（2026-10-30）。
  // 为什么需要：`coldStarting` 只在**本进程内**互斥。代理重启过、
  // 或者同时有两个代理实例时，它们各自看到 8088 不通就各拉起一个 TTS——
  // 实测出现过 Irodori TTS 根实例 2 个，多占 3.3 GB 显存，还互相抢端口。
  //
  // 用 CreateNew('wx') 独占创建：谁先建成谁负责拉起，其他进程只轮询端口。
  // 锁里写时间戳，超过 LOCK_STALE_MS 视为前任已死允许接管，
  // 否则一次异常退出会把冷启动永久锁死。
  const lockPath = path.join(SHARED, 'tts-coldstart.lock')
  const LOCK_STALE_MS = maxWaitMs + 60000
  let holder = false
  const releaseLock = () => {
    if (!holder) return
    try {
      fs.unlinkSync(lockPath)
    } catch (_) {}
    holder = false
  }

  try {
    const fd = fs.openSync(lockPath, 'wx')
    fs.writeSync(fd, String(Date.now()))
    fs.closeSync(fd)
    holder = true
  } catch (_) {
    let age = 0
    try {
      age = Date.now() - Number(fs.readFileSync(lockPath, 'utf8').trim() || 0)
    } catch (_) {}
    if (!(age > LOCK_STALE_MS)) {
      console.log('[tts-cors] 别的进程正在冷启动 TTS（锁 ' + Math.round(age / 1000) + 's），只等不拉')
      const t0w = Date.now()
      while (Date.now() - t0w < maxWaitMs) {
        if (await portOpen(port)) return { ok: true, cold: true, waited: true }
        await new Promise((r) => setTimeout(r, 1000))
      }
      return { ok: false, reason: '等别的进程冷启动超时' }
    }
    console.log('[tts-cors] 冷启动锁已陈旧（' + Math.round(age / 1000) + 's），接管')
    try {
      fs.writeFileSync(lockPath, String(Date.now()), 'utf8')
      holder = true
    } catch (_) {}
  }

  console.log('[tts-cors] 冷启动 TTS（8088 不通，拉起 tts-run.bat）')
  const t0 = Date.now()
  coldStarting = new Promise((resolve) => {
    try {
      require('node:child_process')
        .spawn('cmd.exe', ['/c', TTS_SCRIPT], {
          cwd: __dirname,
          stdio: 'ignore',
          detached: true,
          windowsHide: true,
        })
        .unref()
    } catch (e) {
      console.log('[tts-cors] 冷启动失败：' + String(e.message || e))
      releaseLock()
      return resolve(false)
    }
    const timer = setInterval(async () => {
      if (await portOpen(port)) {
        clearInterval(timer)
        console.log('[tts-cors] TTS 就绪，用了 ' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒')
        releaseLock()
        resolve(true)
      } else if (Date.now() - t0 > maxWaitMs) {
        clearInterval(timer)
        console.log('[tts-cors] TTS 等了 ' + maxWaitMs / 1000 + ' 秒还没起来，放弃')
        releaseLock()
        resolve(false)
      }
    }, 1000)
  })
  const ok = await coldStarting
  coldStarting = null
  return { ok, cold: true }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const pathname = url.pathname

  // 预检直接放行
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }

  const ok = ALLOW.some((p) => pathname === p || pathname.startsWith(p.replace(/\/$/, '') + '/'))
  if (!ok) {
    res.writeHead(404, { ...CORS, 'content-type': 'application/json' })
    return res.end(JSON.stringify({ error: { message: '这个路径不转发：' + pathname } }))
  }

  // 不管前端填的是 http://host:8089 还是 http://host:8089/v1，
  // 到了 Irodori 都必须是 /v1/... 的形式。
  const upstreamPath = pathname === '/health' ? '/health' : (pathname.startsWith('/v1') ? pathname : '/v1' + pathname)

  let body = null
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const chunks = []
    for await (const c of req) chunks.push(c)
    body = Buffer.concat(chunks)
  }

  // 固定 seed：Irodori 每次随机采样，同一句话的语调会有可见抖动。
  // 社区实践是传同一个 seed（比如 42），声质和语气稳定很多。
  // 只对合成接口动手，且不覆盖调用方自己传的值。
  if (body && body.length && /\/audio\/speech$/.test(pathname)) {
    try {
      const j = JSON.parse(body.toString('utf8'))
      let touched = false
      if (j && typeof j === 'object' && j.seed === undefined) {
        j.seed = cfg.ttsSeed
        touched = true
      }
      // 把文字清洗成「能念的」再送合成。
      // 云端模型爱输出 Markdown（**加粗**、列表、代码块），TTS 会把星号念出来。
      // 放在代理层做的原因：AIRI、耳朵、心跳都经过这里，一处清洗全局生效。
      if (j && typeof j === 'object' && typeof j.input === 'string') {
        const cleaned = speakable(j.input)
        if (cleaned !== j.input) {
          j.input = cleaned
          touched = true
        }
      }
      // 音色 LoRA：让所有合成都走微调过的适配器，调用方不用关心
      if (j && typeof j === 'object' && cfg.ttsLoraAdapter) {
        const opt = j.irodori && typeof j.irodori === 'object' ? j.irodori : {}
        if (opt.lora_adapter === undefined) {
          opt.lora_adapter = cfg.ttsLoraAdapter
          j.irodori = opt
          touched = true
        }
      }
      if (touched) body = Buffer.from(JSON.stringify(j), 'utf8')
    } catch (_) {
      // 不是 JSON 就原样转发，别把请求搞坏
    }
  }

  // 合成期间挂标记，让眼睛先别看屏幕。
  // 理由（2026-10-28 实测）：llama.cpp 的 4B 视觉模型和 Irodori TTS 同开时，
  // 峰值在 7300-7850 MiB 之间，卡总共 8151——两者抢显存，驱动在这个区间崩过两次。
  // 视觉看一眼 0.9 秒，TTS 合成一句 3-6 秒，让视觉让路代价很小。
  busyOn()
  try {
    // 冷启动：8088 不在就拉起来。放在 busyOn 之后——
    // 启动期间也该挂上 tts.busy，否则眼会在加载那 17 秒里抢显存。
    const up = await ensureUpstream()
    if (!up.ok) {
      res.writeHead(503, { ...CORS, 'content-type': 'application/json' })
      return res.end(
        JSON.stringify({ error: { message: 'TTS 没起来：' + (up.reason || '冷启动超时，看 shared/tts.log') } }),
      )
    }
    const upstream = await fetch(UPSTREAM + upstreamPath + url.search, {
      method: req.method,
      headers: {
        'content-type': req.headers['content-type'] || 'application/json',
      },
      body: body && body.length ? body : undefined,
    })

    const headers = { ...CORS }
    const ct = upstream.headers.get('content-type')
    if (ct) headers['content-type'] = ct
    const cl = upstream.headers.get('content-length')
    if (cl) headers['content-length'] = cl
    // 把 Irodori 的诊断头透出来，方便确认实际用的 seed / 步数
    for (const [k, v] of upstream.headers) {
      if (k.toLowerCase().startsWith('x-irodori-')) headers[k.toLowerCase()] = v
    }

    const buf = Buffer.from(await upstream.arrayBuffer())
    res.writeHead(upstream.status, headers)
    res.end(buf)
  } catch (e) {
    res.writeHead(502, { ...CORS, 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'TTS 服务没起来：' + String(e.message || e) } }))
  } finally {
    busyOff()
    // 记下这次合成的时间，空闲回收靠它
    if (/\/audio\/speech$/.test(pathname)) {
      lastSpeechAt = Date.now()
      console.log('[tts-cors] 记下合成时间，' + Math.round(IDLE_RESTART_MS / 1000) + ' 秒后回收')
    }
  }
})

// ---------------- 空闲回收（2026-10-29） ----------------
//
// 问题：TTS 的模型一旦加载就常驻 GPU 3.3 GB，不释放（EMPTY_CACHE_INTERVAL
// 清的是 torch 缓存块不是模型）。说过一句话之后显存停在 7764 / 8151，
// 眼只剩 136 MiB，被显存闸门一直挡着 —— 她说完一句就"瞎"了。
//
// 做法：合成完记时间；空闲超过 RINZE_TTS_IDLE_RESTART_MS（默认 5 分钟）
// 就把 TTS 进程杀掉重启，模型跟着进程一起没了，3.3 GB 还给驱动。
// 下次说话走冷启动那条路（`ensureUpstream`），代价是重载十几到一百秒。
//
// 为什么用"重启进程"而不是"卸载模型"：Irodori 没有提供卸载接口，
// 这是唯一真的能腾出显存的办法。
let lastSpeechAt = 0
const IDLE_RESTART_MS = Number(process.env.RINZE_TTS_IDLE_RESTART_MS || 5 * 60 * 1000)

async function reclaimIfIdle() {
  if (!lastSpeechAt) return
  if (Date.now() - lastSpeechAt < IDLE_RESTART_MS) return
  const port = Number(cfg.ttsPort) || 8088
  if (!(await portOpen(port))) {
    lastSpeechAt = 0
    return
  }
  console.log('[tts-cors] 空闲 ' + Math.round(IDLE_RESTART_MS / 1000) + ' 秒，重启 TTS 腾显存给眼')
  try {
    const { execFileSync } = require('node:child_process')
    // 只杀 irodori 的 python，按命令行精确匹配，不碰别的 python
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -match 'irodori_openai_tts' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      ],
      { timeout: 20000, windowsHide: true, stdio: 'ignore' },
    )
  } catch (e) {
    console.log('[tts-cors] 回收失败：' + String(e.message || e).slice(0, 60))
  }
  lastSpeechAt = 0
}

setInterval(() => {
  if (lastSpeechAt) {
    const idle = Math.round((Date.now() - lastSpeechAt) / 1000)
    console.log('[tts-cors] tick 空闲 ' + idle + 's / 阈值 ' + Math.round(IDLE_RESTART_MS / 1000) + 's')
  }
  reclaimIfIdle().catch(() => {})
}, 10000)

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[tts-cors] http://127.0.0.1:${PORT}/v1  ->  ${UPSTREAM}`)
})
