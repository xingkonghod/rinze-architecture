'use strict'
// 集中配置：config.json 是唯一数据源，环境变量只做覆盖。
// 数值都是实测调出来的：搬位置可以，改数值不行（先看 docs/REFACTOR-CHECKLIST.md 第八节）。

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const FILE = path.join(__dirname, 'config.json')
// 云端密钥在 %APPDATA%\rinze-desktop\config.json：只读，不打印、不提交
const APP_CONFIG = path.join(os.homedir(), 'AppData', 'Roaming', 'rinze-desktop', 'config.json')

let cached = null

function envStr(name, fallback) {
  const v = process.env[name]
  return v === undefined || v === '' ? fallback : v
}

function load() {
  if (cached) return cached
  let raw = {}
  try {
    raw = JSON.parse(fs.readFileSync(FILE, 'utf8'))
  } catch (_) {
    raw = {}
  }
  const b = raw.brain || {}
  const l = raw.local || {}
  const e = raw.eye || {}
  const t = raw.tts || {}
  const c = raw.cloud || {}
  const a = raw.access || {}
  const cr = raw.critic || {}
  const criticEnv = String(envStr('RINZE_CRITIC', cr.enabled === false ? '0' : '1')).toLowerCase()

  cached = {
    // brain
    port: Number(envStr('RINZE_BRAIN_PORT', b.port ?? 11500)),
    route: String(envStr('RINZE_ROUTE', b.route ?? 'auto')).toLowerCase(), // auto | local | cloud
    keepAlive: envStr('RINZE_KEEP_ALIVE', b.keepAlive ?? '5m'),
    // local model（brain 聊天 + 视觉共用，保持一致）
    model: envStr('RINZE_MODEL', l.model ?? 'Qwen3-VL-4B-Q4_K_M'),
    visionModel: envStr('RINZE_VISION_MODEL', l.visionModel ?? 'Qwen3-VL-4B-Q4_K_M'),
    ollama: String(envStr('RINZE_OLLAMA', l.ollama ?? 'http://127.0.0.1:11600')).replace(/\/$/, ''),
    visionHost: String(envStr('RINZE_VISION_HOST', l.visionHost ?? 'http://127.0.0.1:11600')).replace(/\/$/, ''),
    numCtx: Number(envStr('RINZE_NUM_CTX', l.numCtx ?? 4096)),
    numGpu: Number(envStr('RINZE_NUM_GPU', l.numGpu ?? 28)),
    // 聊天采样参数。Qwen3-VL 技术报告给 2B/4B/8B instruct 的推荐是
    // temperature=1.0 / top_p=1.0 / top_k=40 / presence_penalty=2.0。
    // 不设的话走 Ollama 默认（约 temp 0.8 / top_p 0.9 / repeat 1.1），
    // 而那套默认是「安全但平庸」，容易写成通用的助手腔。
    chatOptions: (() => {
      const o = l.chatOptions || {}
      return {
        temperature: Number(o.temperature ?? 1.0),
        top_p: Number(o.top_p ?? 1.0),
        top_k: Number(o.top_k ?? 40),
        presence_penalty: Number(o.presence_penalty ?? 1.5),
      }
    })(),
    // eye
    eyeInterval: Math.max(2000, Number(envStr('RINZE_EYE_INTERVAL', e.intervalMs ?? 15000))),
    eyeHost: String(envStr('RINZE_EYE_HOST', e.host ?? 'http://127.0.0.1:11600')).replace(/\/$/, ''),
    eyeModel: envStr('RINZE_EYE_MODEL', e.model ?? 'Qwen3-VL-4B-Q4_K_M'),
    // 工具能碰哪些根目录。config.json 里写 ["C:\\","D:\\"] 就是全权限；
    // 不写就退回用户目录（tools.js 的 rootsOf 会用它）。
    allowRoots: raw.allowRoots ?? [os.homedir()],
    // tts
    ttsProxyPort: Number(envStr('RINZE_TTS_PROXY_PORT', t.proxyPort ?? 8089)),
    ttsUpstream: envStr('RINZE_TTS_UPSTREAM', t.upstream ?? 'http://127.0.0.1:8088'),
  // 固定种子：同一句话每次生成的语气抖动明显减小（社区实践，seed=42）
  // 不传就让 Irodori 随机，声音会「每次略有不同」
  ttsSeed: Number(envStr('RINZE_TTS_SEED', String(t.seed ?? 42))),
  // 音色 LoRA 适配器目录；空字符串表示用原始模型
  ttsLoraAdapter: envStr('RINZE_TTS_LORA', String(t.loraAdapter ?? '')),
    // cloud
    cloudModel: c.model ?? 'deepseek-flash',
    // 全权限模式：'full' = 不再逐次确认（UAC 仍是管理员边界）。
    // 默认 'confirm'；要开全权，改 config.json 的 access.mode。
    accessMode: String(envStr('RINZE_ACCESS', a.mode ?? 'confirm')).toLowerCase(),
    // 事前云端监督：只审高危动作；'0'/false 关闭（会退回兜底规则）。
    criticEnabled: !['0', 'false', 'off', 'no'].includes(criticEnv),
    criticModel: envStr('RINZE_CRITIC_MODEL', cr.model ?? ''),
    criticTimeoutMs: Number(envStr('RINZE_CRITIC_TIMEOUT', cr.timeoutMs ?? 5000)) || 5000,
  }
  return cached
}

// ---------------- 云端密钥配置（只读，不打印） ----------------

let appCache = { at: 0, cfg: null }

// 60 秒缓存，避免每个请求都读盘
function readAppCloud() {
  const now = Date.now()
  if (appCache.cfg && now - appCache.at < 60000) return appCache.cfg
  let out = {}
  try {
    out = JSON.parse(fs.readFileSync(APP_CONFIG, 'utf8'))
  } catch (_) {}
  appCache = { at: now, cfg: out }
  return out
}

function appCloudReady() {
  const c = readAppCloud()
  return !!(c.apiBase && c.apiKey && c.model)
}

module.exports = { load, readAppCloud, appCloudReady }
