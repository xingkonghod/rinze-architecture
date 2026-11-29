'use strict'
// 调用后端：cloud 走 DeepSeek，local 走 Ollama（带图用视觉模型）。

const { load, readAppCloud } = require('./config')
const { hasImage } = require('./text')
const usage = require('./usage')

const cfg = load()
const OLLAMA = cfg.ollama
const VISION_HOST = cfg.visionHost
const LOCAL_MODEL = cfg.model
const VISION_MODEL = cfg.visionModel


// 把响应包一层：读完 clone 里的 usage 就记一笔，原 Response 照常给调用方。
// 用 clone 是因为 body 只能读一次，直接读会把调用方要的响应吃掉。
function tap(resPromise, meta) {
  return resPromise.then((r) => {
    try {
      r.clone()
        .json()
        .then((j) => {
          const u = j && j.usage
          if (u) usage.record({ ...meta, usage: u })
        })
        .catch(() => {})
    } catch (_) {}
    return r
  })
}

// ---------------- 调用后端 ----------------

function upstream(which, payload) {
  if (which === 'cloud') {
    const cfg = readAppCloud()
    const cloudModel = cfg.model || load().cloudModel
    return tap(fetch(`${String(cfg.apiBase || '').replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        ...payload,
        model: cloudModel,
        // 云端默认是思考模式（reasoning_content 也计费）。
        // 陪聊不需要思考——实测「1+1」思考烧 27 token，关掉只要 5。
        // 但任务类请求（要总结、要推理）保留思考，那个确实有用。
        ...(payload._task ? {} : { thinking: { type: 'disabled' } }),
      }),
    }), { provider: 'cloud', model: cloudModel, route: payload._route || 'brain' })
  }
  const vision = hasImage(payload.messages)
  const model = vision ? VISION_MODEL : payload.model || LOCAL_MODEL
  // 视觉走核显，文字走独显——两边可以同时在线
  const host = vision ? VISION_HOST : OLLAMA
  // 采样参数：带 tools 的请求要确定性（工具名和参数不能每次变），
  // 纯聊天用配置里的那套（默认按 Qwen3-VL 技术报告给小模型的推荐值）。
  // 之前一个都没设，全走 Ollama 默认，那套偏保守、容易写成通用助手腔。
  const hasTools = Array.isArray(payload.tools) && payload.tools.length > 0
  const sampling = hasTools
    ? { temperature: 0, top_p: 1 }
    : cfg.chatOptions || {}
  return tap(
    fetch(`${host}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, model, ...sampling }),
    }),
    // 本地也记一笔：不花钱，但能看出调用量（比如眼睛每 15 秒一次）
    { provider: 'local', model, route: payload._route || 'brain' },
  )
}

module.exports = { upstream }
