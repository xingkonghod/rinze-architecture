'use strict'
// HTTP 服务：路由、健康检查、统计、模型列表。业务处理在 brain/index.js。

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { SHARED, readText } = require('./lib')
const { load, readAppCloud, appCloudReady } = require('./config')
const { handleChat, stats, CORS } = require('./brain/index')

const cfg = load()

// 本地 API 令牌：浏览器里的任意网页也能 POST 127.0.0.1，所以 /v1 必须带 token。
// AIRI / Chatbox 的「API Key」填 shared/brain.token 的内容即可。
const TOKEN_FILE = path.join(SHARED, 'brain.token')
let TOKEN = ''
try {
  TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim()
} catch (_) {}
if (!TOKEN) {
  TOKEN = crypto.randomBytes(24).toString('hex')
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.writeFileSync(TOKEN_FILE, TOKEN, 'utf8')
  } catch (_) {
    TOKEN = ''
  }
}

function authorized(req) {
  if (!TOKEN) return false // 令牌持久化失败时拒绝受保护请求；/health 仍可用于排障
  const h = String(req.headers.authorization || '')
  const m = h.match(/^Bearer\s+(.+)$/i)
  const got = m ? m[1] : req.headers['x-rinze-token']
  const a = Buffer.from(String(got || ''), 'utf8')
  const b = Buffer.from(TOKEN, 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// 她说话时让眼睛停一下：Ollama 单请求队列，抢模型只会把她的回复拖慢
const BUSY_FILE = path.join(SHARED, 'brain.busy')

function markBusy(on) {
  try {
    if (on) {
      fs.mkdirSync(SHARED, { recursive: true })
      fs.writeFileSync(BUSY_FILE, String(Date.now()))
    } else {
      fs.unlinkSync(BUSY_FILE)
    }
  } catch (_) {}
}

function createServer() {
  return http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS)
      return res.end()
    }
    const url = new URL(req.url, 'http://localhost')

    // /health 留给 status/selftest/keepalive；所有聊天别名都必须纳入同一鉴权边界。
    const isChat = req.method === 'POST' && url.pathname.endsWith('/chat/completions')
    const needsAuth = isChat || url.pathname.startsWith('/v1') || url.pathname === '/stats'
    if (needsAuth && !authorized(req)) {
      res.writeHead(401, { ...CORS, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: '需要 token：见 shared/brain.token（AIRI 的 API Key）' } }))
    }

    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
      const c = readAppCloud()
      res.writeHead(200, { ...CORS, 'content-type': 'application/json' })
      return res.end(
        JSON.stringify({
          ok: true,
          route: cfg.route,
          local: { model: cfg.model, vision: cfg.visionModel, ollama: cfg.ollama },
          cloud: { ready: appCloudReady(), base: String(c.apiBase || '').replace(/\/\/[^/]+/, '//***'), model: c.model || cfg.cloudModel },
          persona: readText(path.join(__dirname, 'persona.md')).length + ' 字',
        }),
      )
    }

    if (req.method === 'GET' && (url.pathname === '/chat' || url.pathname === '/chat/')) {
      const html = readText(path.join(__dirname, 'public', 'chat.html'))
      res.writeHead(200, { ...CORS, 'content-type': 'text/html; charset=utf-8' })
      return res.end(html)
    }

    if (req.method === 'GET' && url.pathname === '/stats') {
      res.writeHead(200, { ...CORS, 'content-type': 'application/json' })
      return res.end(
        JSON.stringify({
          local: { calls: stats.local.n, avgMs: stats.local.n ? Math.round(stats.local.ms / stats.local.n) : 0 },
          cloud: { calls: stats.cloud.n, avgMs: stats.cloud.n ? Math.round(stats.cloud.ms / stats.cloud.n) : 0 },
          failed: stats.fail,
        }),
      )
    }

    if (req.method === 'GET' && url.pathname === '/v1/models') {
      try {
        const r = await fetch(cfg.ollama + '/v1/models')
        const j = await r.json()
        if (appCloudReady()) {
          j.data = [...(j.data || []), { id: 'cloud:' + cfg.cloudModel, object: 'model', owned_by: 'deepseek' }]
        }
        res.writeHead(200, { ...CORS, 'content-type': 'application/json' })
        return res.end(JSON.stringify(j))
      } catch (e) {
        res.writeHead(502, { ...CORS, 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: { message: String(e.message || e) } }))
      }
    }

    if (isChat) {
      markBusy(true)
      const release = () => markBusy(false)
      res.on('finish', release)
      res.on('close', release)
      return handleChat(req, res)
    }

    res.writeHead(404, { ...CORS, 'content-type': 'text/plain' })
    res.end('rinze-brain: 没有这个路由 ' + url.pathname)
  })
}

module.exports = { createServer }
