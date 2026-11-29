'use strict'
// Load source in a VM with a disposable ROOT: never require live memory/tools.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const SOURCE = path.resolve(__dirname, '..')

function fixture(t, overrides = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rinze-path-contract-'))
  const root = path.join(temp, 'source')
  fs.mkdirSync(root)
  const env = Object.fromEntries(Object.entries(overrides).map(([key, value]) => [key, path.join(temp, value)]))
  let memory
  t.after(() => {
    try { if (memory) memory.open().close() } catch (_) {}
    fs.rmSync(temp, { recursive: true, force: true })
  })
  let lib
  function load(file) {
    const module = { exports: {} }
    const allowed = {
      'node:fs': fs,
      'node:fs/promises': fs.promises,
      'node:path': path,
      'node:os': { homedir: () => path.join(temp, 'home') },
      'node:child_process': { spawn: () => { throw new Error('Desktop/process access forbidden') } },
      './shellallow': {},
    }
    const safeRequire = (name) => {
      if (name === './lib') return lib
      if (name === 'node:sqlite' && file === 'memory.js') return require('node:sqlite')
      if (Object.hasOwn(allowed, name)) return allowed[name]
      throw new Error('Unexpected dependency: ' + name)
    }
    vm.runInNewContext(fs.readFileSync(path.join(SOURCE, file), 'utf8'), {
      module, exports: module.exports, require: safeRequire, __dirname: root,
      process: { env }, console,
    }, { filename: path.join(root, file) })
    return module.exports
  }
  lib = load('lib.js')
  return { temp, root, env, lib, tools: () => load('tools.js'), memory: () => (memory = load('memory.js')) }
}

test('RINZE_DB creates its missing parent, not ROOT/data', (t) => {
  const f = fixture(t, { RINZE_DB: 'db/nested/test.db' })
  const memory = f.memory()
  assert.doesNotThrow(() => memory.open())
  assert.equal(memory.DB_FILE, f.env.RINZE_DB)
  assert.equal(fs.existsSync(f.env.RINZE_DB), true)
  assert.equal(fs.existsSync(path.join(f.root, 'data')), false)
})

test('RINZE_DB alone does not create ROOT/data for an existing parent', (t) => {
  const f = fixture(t, { RINZE_DB: 'test.db' })
  f.memory().open()
  assert.equal(fs.existsSync(path.join(f.root, 'data')), false)
})

for (const [label, overrides, target] of [
  ['default', {}, 'root'],
  ['DB override', { RINZE_DB: 'db/test.db' }, 'db'],
  ['shared override', { RINZE_SHARED: 'isolated-shared' }, 'shared'],
  ['both overrides', { RINZE_DB: 'db/test.db', RINZE_SHARED: 'isolated-shared' }, 'shared'],
]) {
  test(`memory exports honor ${label} without changing default paths`, (t) => {
    const f = fixture(t, overrides)
    if (f.env.RINZE_DB) fs.mkdirSync(path.dirname(f.env.RINZE_DB), { recursive: true })
    const memory = f.memory()
    memory.setFact('test-key', 'test-value')
    const day = new Date().toISOString().slice(0, 10)
    memory.remember({ text: 'isolated episode' })
    const dir = path.join(target === 'root' ? f.root : target === 'db' ? path.dirname(f.env.RINZE_DB) : f.lib.SHARED, 'memory')
    for (const result of [memory.exportFacts(), memory.exportDay(day), memory.exportReadme()]) {
      assert.equal(result.ok, true)
      assert.equal(path.dirname(result.file), dir)
      assert.equal(fs.existsSync(result.file), true)
    }
    assert.match(fs.readFileSync(path.join(dir, 'facts.md'), 'utf8'), /test-value/)
    if (target !== 'root') assert.equal(fs.existsSync(path.join(f.root, 'memory')), false)
    if (f.env.RINZE_DB) assert.equal(fs.existsSync(path.join(f.root, 'data')), false)
    else assert.equal(memory.DB_FILE, path.join(f.root, 'data', 'rinze.db'))
  })
}

for (const isolated of [false, true]) {
  test(`leave_note uses lib.SHARED (${isolated ? 'override' : 'default'})`, async (t) => {
    const f = fixture(t, isolated ? { RINZE_SHARED: 'isolated-shared' } : {})
    const result = await f.tools().runTool('leave_note', { text: 'isolated note', open: false })
    const notes = path.join(f.lib.SHARED, 'notes')
    assert.equal(fs.existsSync(notes), true)
    const files = fs.readdirSync(notes)
    assert.equal(files.length, 1)
    assert.equal(fs.readFileSync(path.join(notes, files[0]), 'utf8'), 'isolated note\n')
    assert.ok(result.endsWith(path.join(notes, files[0])))
    if (isolated) assert.equal(fs.existsSync(path.join(f.root, 'shared')), false)
  })

  test(`read_errors reads lib.SHARED (${isolated ? 'override' : 'default'})`, async (t) => {
    const f = fixture(t, isolated ? { RINZE_SHARED: 'isolated-shared' } : {})
    const tools = f.tools()
    assert.equal(await tools.runTool('read_errors', {}), '没有错误记录。')
    fs.mkdirSync(f.lib.SHARED, { recursive: true })
    const lines = Array.from({ length: 45 }, (_, i) => 'isolated-error-' + i)
    fs.writeFileSync(path.join(f.lib.SHARED, 'error.log'), lines.join('\n') + '\n', 'utf8')
    if (isolated) {
      fs.mkdirSync(path.join(f.root, 'shared'))
      fs.writeFileSync(path.join(f.root, 'shared', 'error.log'), 'wrong-root-error\n', 'utf8')
    }
    assert.equal(await tools.runTool('read_errors', {}), lines.slice(-40).join('\n'))
  })
}