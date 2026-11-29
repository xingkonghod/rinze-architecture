'use strict'

// rinze-eye：定时截屏 → 送到本地 4B 视觉模型 → 写出一行「她看到的事」。
// brain 会读取 shared/eye.json，把她最近看到的东西带进对话上下文。
//
//   截图(powershell) → Ollama 11434 /api/chat → shared/eye.json → brain 注入

const { spawn } = require('node:child_process')

// 单实例守卫：重复启动的这份直接退出（见 singleton.js）
require('./singleton')('eye')
const llm = require('./llm')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = __dirname
const SHARED = path.join(ROOT, 'shared')
const OUT = path.join(SHARED, 'eye.json')
const SHOT = path.join(os.tmpdir(), 'rinze-eye.png')
const CAPTURE = path.join(ROOT, 'capture.ps1')
const PAUSE = path.join(SHARED, 'eye.pause')
const BUSY = path.join(SHARED, 'brain.busy')
// TTS 合成期间让路：两者抢显存，同开时峰值 7300-7850 MiB，驱动在这个区间崩过。
const TTS_BUSY = path.join(SHARED, 'tts.busy')

const { load } = require('./config')
const cfg = load()
const INTERVAL = cfg.eyeInterval
const HOST = cfg.eyeHost
const MODEL = cfg.eyeModel
// 必须跟 brain 用同一个上下文尺寸，否则每次交替都会触发 11 秒重载。
const NUM_CTX = cfg.numCtx
// 必须和 brain 聊天用同一套参数。不然 Ollama 会在「眼睛」和「聊天」之间
// 反复重载模型——实测每次多花 5-6 秒，还会把对方的 KV cache 冲掉。
const NUM_GPU = cfg.numGpu
const KEEP_ALIVE = cfg.keepAlive
const MAX_KEEP = 12

const PROMPT = '用一句话描述这张屏幕截图，不超过40个字。只说你看到了什么，不要评价、不要建议、不要客套。'

let observations = []
let lastHash = ''
let busy = false
let vramSkips = 0
let lastError = ''
let seen = 0
let skipped = 0

function nowIso() {
  return new Date().toISOString()
}

function save() {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.writeFileSync(
      OUT,
      JSON.stringify({ updatedAt: nowIso(), lastError, stats: { seen, skipped }, observations: observations.slice(-MAX_KEEP) }),
      'utf8',
    )
  } catch (_) {}
}

function capture() {
  return new Promise((resolve, reject) => {
    const p = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CAPTURE, SHOT],
      { windowsHide: true },
    )
    let err = ''
    p.stderr.on('data', (d) => {
      err += d.toString()
    })
    p.on('error', reject)
    p.on('close', (code) => {
      if (code === 0 && fs.existsSync(SHOT)) resolve()
      else reject(new Error('截图失败: ' + (err.slice(0, 200) || 'exit ' + code)))
    })
  })
}

async function describe(base64) {
  // 走统一层（llm.js）。这是整个项目里换栈收益最大的一处：
  // Ollama 把视觉编码放 CPU（1280×720 一次 9.75 秒），
  // llama.cpp 把 mmproj offload 到 GPU（同样一张 0.86 秒）。实测 11 倍。
  const out = await llm.chat({
    messages: [{ role: 'user', content: PROMPT, images: [base64] }],
    model: MODEL,
    temperature: 0.2,
    maxTokens: 96,
  })
  const text = String(out.content || '').replace(/\s+/g, ' ').trim()
  if (!text) throw new Error('视觉模型没说话')
  return text
}

// 显存闸门（2026-10-29）。
// 起因：TTS 模型常驻 GPU 3.3 GB + llama 4 GB = 7362，加视觉 294 MiB 到 7656，
// 离驱动崩机线 7800 只剩 144 MiB。开个浏览器标签就可能顶崩（历史上崩过两次）。
//
// 做法：每轮先问驱动还剩多少，低于阈值就跳过这一轮，下一次再试。
// 为什么用 nvidia-smi 而不是自己记账：显存是共享的，别的程序也在吃，
// 只有问驱动才知道真实余量。
//
// 阈值为什么是 480（2026-10-30 实测，不是拍的）：
//
//   TTS 不在时：基线 4229 → 视觉峰值 4229    增量 0
//   TTS 在时：  基线 7362 → 视觉峰值 7656    增量 294
//
// 视觉本身不「额外」吃显存——是 llama 在 TTS 占着的时候按剩余空间
// 分配了较小的 compute buffer，看图时才临时扩 294 MiB。
//
// 崩机线约 7800。要让视觉之后 used <= 7700（留 100 MiB 余量）：
//   视觉前 used <= 7406 → 驱动 free >= 451
// 480 留的就是这个 30 MiB 的富余。
//
// **不要因为「视觉只要 294」就把阈值调低到 300** ——294 是增量不是余量，
// 调低会让 used 直接顶到 7800 以上（历史上崩过两次）。
// 真要放开，方向是先把 TTS 回收掉腾出 3.3 GB，而不是压这个阈值。
const VRAM_FLOOR_MIB = Number(process.env.RINZE_EYE_VRAM_FLOOR || 480)

function freeVramMiB() {
  try {
    const out = require('node:child_process')
      .execFileSync('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      })
      .trim()
    const n = parseInt(out, 10)
    return Number.isFinite(n) ? n : null
  } catch (_) {
    // 问不到就别拦——宁可漏一次保护，也不要因为查询失败让她彻底看不见
    return null
  }
}

async function tick() {
  if (busy) return
  if (fs.existsSync(PAUSE)) return
  const free = freeVramMiB()
  if (free !== null && free < VRAM_FLOOR_MIB) {
    vramSkips++
    if (vramSkips % 10 === 1) {
      console.log('[eye] 显存只剩 ' + free + ' MiB（下限 ' + VRAM_FLOOR_MIB + '），跳过这一轮')
    }
    return
  }
  // 凛世正在说话时让路：Ollama 一次只跑一个请求，抢模型只会让她变慢
  if (fs.existsSync(BUSY)) return
  if (fs.existsSync(TTS_BUSY)) return
  busy = true
  try {
    await capture()
    const buf = fs.readFileSync(SHOT)
    const hash = crypto.createHash('sha1').update(buf).digest('hex')
    if (hash === lastHash) {
      skipped++
      return
    }
    lastHash = hash
    const text = await describe(buf.toString('base64'))
    observations.push({ at: nowIso(), text })
    observations = observations.slice(-MAX_KEEP)
    seen++
    lastError = ''
    save()
    console.log(`[eye] ${text}`)
  } catch (e) {
    lastError = String(e.message || e)
    save()
    console.log('[eye] 出错:', lastError)
  } finally {
    busy = false
  }
}

// 开机先预热一次，把 Vulkan 上那次 30 秒的编码器初始化吃掉
async function warmup() {
  try {
    // 走统一层。原来这里直接打 /api/chat，迁到 llama.cpp 之后那个路径没了，
    // 每次启动都打一行 HTTP 404（实测 2026-10-28）。
    await llm.chat({
      messages: [{ role: 'user', content: '回一个字：好' }],
      model: MODEL,
      maxTokens: 4,
    })
    console.log('[eye] 预热: ok (' + llm.providerName() + ')')
  } catch (e) {
    console.log('[eye] 预热失败:', String(e.message || e))
  }
}


console.log(`[eye] 间隔 ${INTERVAL}ms  视觉服务 ${HOST}  模型 ${MODEL}`)
observations = (() => {
  try {
    return JSON.parse(fs.readFileSync(OUT, 'utf8')).observations || []
  } catch (_) {
    return []
  }
})()
warmup().then(() => {
  save()
  tick()
  setInterval(tick, INTERVAL)
})
