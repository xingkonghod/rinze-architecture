'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const crypto = require('node:crypto')

// Load only server.js; all I/O and application imports are replaced with fakes.
// Never open a socket, load private config, or touch the real shared directory.
const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8')
const chatPaths = ['/v1/chat/completions', '/chat/completions', '/custom/chat/completions']

function harness({ token = 'test-token-only', writeFails = false } = {}) {
  const state = { chats: 0, writes: [], unlinks: [] }
  const fakeFs = {
    readFileSync() { if (token === null) throw new Error('missing token'); return token },
    mkdirSync() {},
    writeFileSync(file, value) { if (writeFails) throw new Error('fixture: write denied'); state.writes.push({ file, value }) },
    unlinkSync(file) { state.unlinks.push(file) },
  }
  const fakeCrypto = { randomBytes: (n) => Buffer.alloc(n, 1), timingSafeEqual: crypto.timingSafeEqual }
  const modules = {
    'node:http': { createServer: (handler) => ({ handler }) },
    'node:fs': fakeFs,
    'node:path': path,
    'node:crypto': fakeCrypto,
    './lib': { SHARED: 'fixture-shared', readText: () => 'fixture' },
    './config': { load: () => ({}), readAppCloud: () => ({}), appCloudReady: () => false },
    './brain/index': {
      CORS: {}, stats: { local: { n: 0 }, cloud: { n: 0 }, fail: 0 },
      handleChat(req, res) { state.chats++; res.writeHead(200); res.end('fixture chat') },
    },
  }
  const sandbox = {
    module: { exports: {} }, Buffer, URL, __dirname: path.resolve(__dirname, '..'),
    require(name) { assert.ok(Object.hasOwn(modules, name), `unexpected import: ${name}`); return modules[name] },
  }
  vm.runInNewContext(source, sandbox, { filename: 'server.js', timeout: 1000 })
  const server = sandbox.module.exports.createServer()
  return {
    state,
    async request(url, headers = {}, method = 'POST') {
      const result = { status: null, body: '', listeners: {} }
      const res = {
        writeHead(status) { result.status = status },
        end(body = '') { result.body = body; result.listeners.finish?.() },
        on(event, callback) { result.listeners[event] = callback },
      }
      await server.handler({ method, url, headers }, res)
      return result
    },
  }
}

test('server auth: every accepted chat path requires a token before side effects', async () => {
  for (const url of chatPaths) {
    const h = harness()
    assert.equal((await h.request(url)).status, 401, url)
    assert.equal(h.state.chats, 0, url)
    assert.equal(h.state.writes.length, 0, url)
  }
})

test('server auth: invalid tokens cannot reach any chat alias', async () => {
  for (const url of chatPaths) {
    for (const headers of [{ authorization: 'Bearer wrong' }, { 'x-rinze-token': 'wrong' }]) {
      const h = harness()
      assert.equal((await h.request(url, headers)).status, 401, url)
      assert.equal(h.state.chats, 0, url)
    }
  }
})

test('server auth: both existing token transports preserve chat aliases', async () => {
  for (const url of chatPaths) {
    for (const headers of [{ authorization: 'Bearer test-token-only' }, { 'x-rinze-token': 'test-token-only' }]) {
      const h = harness()
      assert.equal((await h.request(url, headers)).status, 200, url)
      assert.equal(h.state.chats, 1, url)
    }
  }
})

test('server auth: failed token persistence denies protected requests', async () => {
  for (const url of chatPaths) {
    for (const headers of [{}, { authorization: 'Bearer arbitrary' }]) {
      const h = harness({ token: null, writeFails: true })
      assert.equal((await h.request(url, headers)).status, 401, url)
      assert.equal(h.state.chats, 0, url)
    }
  }
  const h = harness({ token: null, writeFails: true })
  assert.equal((await h.request('/stats', {}, 'GET')).status, 401)
  assert.equal((await h.request('/v1/models', {}, 'GET')).status, 401)
})

test('server auth: health remains public when token persistence fails', async () => {
  const h = harness({ token: null, writeFails: true })
  for (const url of ['/health', '/']) {
    const response = await h.request(url, {}, 'GET')
    assert.equal(response.status, 200)
    assert.equal(JSON.parse(response.body).ok, true)
  }
  assert.equal(h.state.chats, 0)
})

test('server auth: newly persisted tokens authorize requests', async () => {
  const h = harness({ token: null })
  assert.equal(h.state.writes.length, 1)
  const generated = h.state.writes[0].value
  assert.equal((await h.request('/v1/chat/completions', { authorization: `Bearer ${generated}` })).status, 200)
  assert.equal(h.state.chats, 1)
})

test('server auth: OPTIONS preflight remains public and has no chat side effects', async () => {
  const h = harness({ token: null, writeFails: true })
  for (const url of chatPaths) assert.equal((await h.request(url, {}, 'OPTIONS')).status, 204)
  assert.equal(h.state.chats, 0)
})

test('server auth: stats and models keep their existing authentication boundary', async () => {
  const h = harness()
  for (const url of ['/stats', '/v1/models']) assert.equal((await h.request(url, {}, 'GET')).status, 401)
  assert.equal((await h.request('/stats', { authorization: 'Bearer test-token-only' }, 'GET')).status, 200)
})

test('server auth: unrelated routes still return not found', async () => {
  const h = harness()
  assert.equal((await h.request('/not-a-chat-route')).status, 404)
  assert.equal(h.state.chats, 0)
})