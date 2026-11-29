'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const source = fs.readFileSync(path.join(__dirname, '../store/recent.js'), 'utf8')

function fixture(initial = []) {
  let saved = JSON.stringify(initial)
  let now = Date.parse('2026-11-01T12:00:00Z')
  const writes = []
  const shared = path.resolve('fixture-shared')
  const modules = {
    'node:fs': {
      readFileSync(file) { assert.equal(file, path.join(shared, 'recent-tools.json')); return saved },
      mkdirSync(file) { assert.equal(file, shared) },
      writeFileSync(file, text) { assert.equal(file, path.join(shared, 'recent-tools.json')); saved = text; writes.push(text) },
    },
    'node:path': path,
    '../lib': { SHARED: shared },
  }
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])) } static now() { return now } }
  const sandbox = { module: { exports: {} }, Date: Clock, require(name) {
    assert.ok(Object.hasOwn(modules, name), `unexpected dependency: ${name}`)
    return modules[name]
  } }
  vm.runInNewContext(source, sandbox, { timeout: 1000 })
  return { api: sandbox.module.exports, writes, rows: () => JSON.parse(saved), advance(ms) { now += ms } }
}

const entry = (name, text, at = '2026-11-01T11:59:00Z') => ({ name, text, at, path: text })

test('recent: repeated records persist and display only the newest entry', () => {
  const h = fixture()
  for (const name of ['first', 'second', 'third']) h.api.record('read_file', { path: name }, name)
  assert.equal(h.rows().length, 1)
  assert.equal(h.rows()[0].text, 'third')
  assert.match(h.api.recentText(), /third/)
  assert.doesNotMatch(h.api.recentText(), /first|second/)
})

test('recent: historical oversized cache is bounded before prompt injection', () => {
  const h = fixture([entry('read_file', 'old-first'), entry('read_file', 'old-second'), entry('read_file', 'newest')])
  assert.match(h.api.recentText(), /newest/)
  assert.doesNotMatch(h.api.recentText(), /old-first|old-second/)
  assert.equal(h.writes.length, 0)
  h.api.record('list_dir', { path: 'fresh-path' }, 'fresh')
  assert.equal(h.rows().length, 1)
  assert.equal(h.rows()[0].text, 'fresh')
})

test('recent: TTL boundary and expiry preserve hasRecent agreement', () => {
  const h = fixture()
  h.api.record('read_file', {}, 'retained')
  h.advance(10 * 60 * 1000)
  assert.equal(h.api.hasRecent(), true)
  assert.match(h.api.recentText(), /retained/)
  h.advance(1)
  assert.equal(h.api.hasRecent(), false)
  assert.equal(h.api.recentText(), '')
})

test('recent: record and historical prompt text retain the 300 character cap', () => {
  const h = fixture()
  h.api.record('read_file', {}, 'x'.repeat(301))
  assert.equal(h.rows()[0].text.length, 300)
  const legacy = fixture([{ ...entry('read_file', 'y'.repeat(301)), path: 'fixture-file' }])
  assert.match(legacy.api.recentText(), new RegExp('y{300}'))
  assert.doesNotMatch(legacy.api.recentText(), new RegExp('y{301}'))
})

test('recent: unsupported tools do not overwrite the cache', () => {
  const h = fixture([entry('read_file', 'original')])
  h.api.record('run_shell', {}, 'ignored')
  assert.equal(h.writes.length, 0)
  assert.equal(h.rows()[0].text, 'original')
})
