'use strict'
// 统一的模型调用层：同一套接口，背后可以是 Ollama，也可以是 llama.cpp。
//
// 为什么要有这一层：
//   2026-10-28 实测，Ollama 把视觉编码器放在 CPU 上（日志 `CLIP using CPU backend`），
//   看一次屏幕 9.75 秒；换成 llama.cpp 把 mmproj offload 到 GPU 之后是 0.86 秒，11 倍。
//   但 Ollama 的工具调用已经调好了，不能一下全扔。
//   所以做成可切换：RINZE_LLM=ollama|llamacpp，默认 llamacpp，Ollama 留着随时能退。
//
// 两家的差异都在这里吃掉：
//   Ollama      POST /api/chat      {model, messages, tools, format, options:{...}}
//               tool_calls[].function.arguments 是**对象**
//   llama.cpp   POST /v1/chat/completions  OpenAI 风格
//               tool_calls[].function.arguments 是**JSON 字符串**
//               图片走 content 数组里的 image_url（data URI）

const usage = require('./usage')
const OLLAMA = process.env.RINZE_OLLAMA || 'http://127.0.0.1:11434'
const LLAMACPP = process.env.RINZE_LLAMACPP || 'http://127.0.0.1:11600'
const PROVIDER = (process.env.RINZE_LLM || 'llamacpp').toLowerCase()

// llama.cpp 是单模型服务，模型名只是为了兼容 OpenAI 的字段，随便给一个
const LLAMACPP_MODEL = process.env.RINZE_LLAMACPP_MODEL || 'local'

function providerName() {
  return PROVIDER === 'ollama' ? 'ollama' : 'llamacpp'
}

// 把统一的 messages 转成两家的形状。
// 统一形状：{ role, content: string, images?: [base64...], tool_calls?, tool_call_id? }
function toOpenAI(messages) {
  return messages.map((m) => {
    const out = { role: m.role }
    if (m.images && m.images.length) {
      const parts = []
      if (m.content) parts.push({ type: 'text', text: String(m.content) })
      for (const b64 of m.images) {
        // 已经是 data URI 就不再包一次
        const url = String(b64).startsWith('data:') ? b64 : 'data:image/png;base64,' + b64
        parts.push({ type: 'image_url', image_url: { url } })
      }
      out.content = parts
    } else {
      out.content = m.content ?? ''
    }
    if (m.tool_calls) out.tool_calls = m.tool_calls
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id
    if (m.name) out.name = m.name
    return out
  })
}

// llama.cpp 返回的 arguments 是字符串，Ollama 是对象。
// 统一成对象，调用方就不用管谁给的。
function normalizeToolCalls(calls) {
  if (!Array.isArray(calls)) return []
  return calls.map((c, i) => {
    const fn = c.function || {}
    let args = fn.arguments
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args)
      } catch (_) {
        args = {}
      }
    }
    if (!args || typeof args !== 'object') args = {}
    return { id: c.id || `call_${i}`, name: fn.name || c.name || '', arguments: args }
  })
}

/**
 * 统一入口。
 * @param {object} opt
 *   messages  统一的 messages 数组
 *   tools     工具定义（OpenAI 格式），可选
 *   schema    JSON Schema 约束输出，可选
 *   temperature, maxTokens
 */
async function chat(opt) {
  const { messages = [], tools, schema, temperature = 0.8, maxTokens, model, route } = opt || {}
  if (providerName() === 'ollama') return chatOllama({ messages, tools, schema, temperature, maxTokens, model })
  return chatLlama({ messages, tools, schema, temperature, maxTokens, route })
}

async function chatLlama({ messages, tools, schema, temperature, maxTokens, route }) {
  const body = {
    model: LLAMACPP_MODEL,
    messages: toOpenAI(messages),
    temperature,
    stream: false,
  }
  if (maxTokens) body.max_tokens = maxTokens
  if (tools && tools.length) {
    body.tools = tools
    body.tool_choice = 'auto'
  }
  if (schema) body.response_format = { type: 'json_schema', json_schema: { name: 'out', schema } }

  const r = await fetch(`${LLAMACPP}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error('llama.cpp 返回 ' + r.status + ' ' + (await r.text()).slice(0, 200))
  const j = await r.json()
  const msg = (j.choices && j.choices[0] && j.choices[0].message) || {}
  // 变量名不能叫 usage —— 会遮住模块级的记账模块
  const u = j.usage || {}
  const timings = j.timings || {}
  const result = {
    content: String(msg.content || ''),
    toolCalls: normalizeToolCalls(msg.tool_calls),
    usage: {
      prompt: u.prompt_tokens ?? timings.prompt_n ?? 0,
      completion: u.completion_tokens ?? timings.predicted_n ?? 0,
      promptMs: timings.prompt_ms ?? 0,
    },
    raw: j,
  }
  // 本地不花钱，但记一笔能看到调用量（眼睛每 15 秒一次那种）
  try {
    usage.record({
      provider: 'local',
      model: LLAMACPP_MODEL,
      route: route || 'llm',
      usage: { prompt_tokens: result.usage.prompt, completion_tokens: result.usage.completion },
    })
  } catch (_) {}
  return result
}


async function chatOllama({ messages, tools, schema, temperature, maxTokens, model: wantModel }) {
  const model = wantModel || process.env.RINZE_OLLAMA_MODEL || 'qwen3-vl:4b-instruct-q4_K_M'
  const body = {
    model,
    messages: messages.map((m) => {
      const out = { role: m.role, content: m.content ?? '' }
      if (m.images && m.images.length) out.images = m.images
      if (m.tool_calls) out.tool_calls = m.tool_calls
      if (m.tool_call_id) {
        // Ollama 用 tool_name 关联，这里留空也能跑，但尽量带上
        out.tool_call_id = m.tool_call_id
      }
      return out
    }),
    stream: false,
    options: {
      temperature,
      num_ctx: Number(process.env.RINZE_NUM_CTX || 6144),
      num_gpu: Number(process.env.RINZE_NUM_GPU || 24),
      keep_alive: process.env.RINZE_KEEP_ALIVE || '5m',
    },
  }
  if (maxTokens) body.options.num_predict = maxTokens
  if (tools && tools.length) body.tools = tools
  if (schema) body.format = schema

  const r = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error('Ollama 返回 ' + r.status)
  const j = await r.json()
  const msg = j.message || {}
  return {
    content: String(msg.content || ''),
    toolCalls: normalizeToolCalls(msg.tool_calls),
    usage: {
      prompt: j.prompt_eval_count || 0,
      completion: j.eval_count || 0,
      promptMs: (j.prompt_eval_duration || 0) / 1e6,
    },
    raw: j,
  }
}


/**
 * 带 logprobs 的调用。只会走 llama.cpp。
 *
 * 为什么需要它：定位那套靠轴向 σ 判断「该不该弃权」——
 * σ>=100 的样本正确率 0%，σ<100 的是 44%。拿不到 logprobs 就没法弃权。
 *
 * 两家形状：
 *   Ollama    logprobs[]       每个元素 {token, logprob, top_logprobs}
 *   llama.cpp choices[0].logprobs.content[]  每个元素 {token, logprob, top_logprobs:[{token,logprob}]}
 * 这里统一成 Ollama 那种扁平数组，axialSigma 不用改。
 */
async function chatLogprobs(opt) {
  const { messages = [], temperature = 0, maxTokens } = opt || {}
  const body = {
    model: LLAMACPP_MODEL,
    messages: toOpenAI(messages),
    temperature,
    stream: false,
    logprobs: true,
    top_logprobs: 1,
  }
  if (maxTokens) body.max_tokens = maxTokens
  const r = await fetch(`${LLAMACPP}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error('llama.cpp 返回 ' + r.status)
  const j = await r.json()
  const ch = (j.choices && j.choices[0]) || {}
  const msg = ch.message || {}
  const raw = (ch.logprobs && ch.logprobs.content) || []
  // 拍平成 Ollama 那种：{token, logprob, top_logprobs: [...]}
  const flat = raw.map((e) => ({
    token: e.token,
    logprob: e.logprob,
    top_logprobs: (e.top_logprobs || []).map((t) => ({ token: t.token, logprob: t.logprob })),
  }))
  return { content: String(msg.content || ''), logprobs: flat, usage: j.usage || {} }
}
async function health() {
  const url = providerName() === 'ollama' ? `${OLLAMA}/api/tags` : `${LLAMACPP}/health`
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000) })
    return r.ok
  } catch (_) {
    return false
  }
}

module.exports = { chat, chatLogprobs, health, providerName, OLLAMA, LLAMACPP, PROVIDER }
