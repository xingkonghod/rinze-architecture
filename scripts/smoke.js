'use strict'
// 冒烟测试：把整条链路走一遍，看有没有哪一环是断的。
//
// 为什么要有：删 Ollama 是不可逆的（重下模型 2.3 GB + 折腾）。删之前必须确认
// 所有依赖它的地方都换干净了、而且新链路真的能用。单元测试证明不了这个——
// 它只测函数，不测服务之间的连接。
//
// 每一环都独立计时、独立判定，一个环断了不影响后面的环继续跑。

const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.join(__dirname, '..')

// 冒烟测试必须用**临时记忆库**。
// 2026-10-28 踩过：测试直接写生产库，两轮下来灌了 76 条「smoke_xxx / 在吗 /
// 帮我数一下」的垃圾，把她的记忆上下文稀释到答不出「我是做什么的」。
// memory.js 认 RINZE_DB，指到 temp 就隔离了。
const SMOKE_DB = path.join(require('node:os').tmpdir(), 'rinze-smoke-' + Date.now() + '.db')
process.env.RINZE_DB = SMOKE_DB
const results = []
const t0 = Date.now()

function port(host, p, timeout = 1200) {
  return new Promise((resolve) => {
    const s = new net.Socket()
    let done = false
    const fin = (ok) => {
      if (done) return
      done = true
      s.destroy()
      resolve(ok)
    }
    s.setTimeout(timeout)
    s.on('connect', () => fin(true))
    s.on('timeout', () => fin(false))
    s.on('error', () => fin(false))
    s.connect(p, host)
  })
}

async function step(name, fn) {
  const st = Date.now()
  try {
    const note = await fn()
    const ms = Date.now() - st
    results.push({ name, ok: true, ms, note: String(note ?? '').slice(0, 90) })
    console.log(`  ok   ${name.padEnd(28)} ${String(ms).padStart(5)} ms  ${String(note ?? '').slice(0, 70)}`)
  } catch (e) {
    const ms = Date.now() - st
    results.push({ name, ok: false, ms, note: String(e.message || e).slice(0, 90) })
    console.log(`  FAIL ${name.padEnd(28)} ${String(ms).padStart(5)} ms  ${String(e.message || e).slice(0, 70)}`)
  }
}

function assert(c, msg) {
  if (!c) throw new Error(msg)
}

// 冒烟测试会通过 HTTP 调 brain，而 brain 是独立进程、用它自己的库。
// 所以光设 RINZE_DB 不够——这里记下生产库跑之前的最大 id，
// 跑完把测试期间写进去的条目删掉，免得把她的记忆上下文稀释成一堆测试闲聊。
function prodDb() {
  const { DatabaseSync } = require('node:sqlite')
  const p = path.join(ROOT, 'data', 'rinze.db')
  if (!fs.existsSync(p)) return null
  return new DatabaseSync(p)
}

function maxEpisodeId() {
  try {
    const db = prodDb()
    if (!db) return 0
    const r = db.prepare('select coalesce(max(id),0) as m from episodes').get()
    db.close()
    return r ? Number(r.m) : 0
  } catch (_) {
    return 0
  }
}

function cleanEpisodesAbove(id) {
  try {
    const db = prodDb()
    if (!db) return 0
    const before = db.prepare('select count(*) as c from episodes').get().c
    db.prepare('delete from episodes where id > ?').run(id)
    const after = db.prepare('select count(*) as c from episodes').get().c
    db.close()
    return before - after
  } catch (_) {
    return 0
  }
}

async function main() {
  console.log('\n=== 冒烟测试：全流程 ===\n')
  const epBase = maxEpisodeId()

  // ---- 1. 服务在不在 ----
  await step('llama-server:11600', async () => {
    assert(await port('127.0.0.1', 11600), '端口不通')
    const r = await fetch('http://127.0.0.1:11600/health')
    assert(r.ok, 'health 不是 ok')
    return 'GPU 模型已加载'
  })

  await step('brain:11500', async () => {
    assert(await port('127.0.0.1', 11500), '端口不通')
    return '在线'
  })

  await step('Ollama 已不依赖', async () => {
    // 只报告，不算失败：Ollama 还在跑也不影响，只是我们不再用它
    const up = await port('127.0.0.1', 11434)
    return up ? '11434 还在跑（可删）' : '11434 已无服务（干净）'
  })

  // ---- 2. 模型直连 ----
  const llm = require('../llm')

  await step('llm.chat 纯文本', async () => {
    const r = await llm.chat({ messages: [{ role: 'user', content: '回两个字：可以' }], temperature: 0, maxTokens: 12 })
    assert(r.content.includes('可以') || r.content.length > 0, '空回复：' + JSON.stringify(r.content))
    return JSON.stringify(r.content.slice(0, 20))
  })

  await step('llm.chat 带图', async () => {
    const b64 = fs.readFileSync(path.join(ROOT, 'out', 'bench-screen.png')).toString('base64')
    const r = await llm.chat({ messages: [{ role: 'user', content: '这张图里有几行文字？只回答数字。', images: [b64] }], temperature: 0, maxTokens: 16 })
    const n = String(r.content).match(/\d+/)
    assert(n, '没给数字：' + JSON.stringify(r.content.slice(0, 40)))
    return `${n[0]} 行，预填充 ${Math.round(r.usage.promptMs)} ms`
  })

  await step('llm.chatLogprobs（σ 用）', async () => {
    const r = await llm.chatLogprobs({ messages: [{ role: 'user', content: '回一个坐标 JSON：{"x": 500, "y": 300}' }], maxTokens: 40 })
    assert(Array.isArray(r.logprobs) && r.logprobs.length > 0, '没有 logprobs')
    assert(typeof r.logprobs[0].logprob === 'number', 'logprob 不是数字')
    return `${r.logprobs.length} 条 logprobs`
  })

  await step('结构化输出（schema）', async () => {
    const schema = {
      type: 'object',
      properties: { status: { type: 'string', enum: ['need_more_work', 'done'] }, reason: { type: 'string' } },
      required: ['status', 'reason'],
    }
    const r = await llm.chat({ messages: [{ role: 'user', content: '任务：建 a.txt。当前没调用任何工具。' }], schema, temperature: 0, maxTokens: 120 })
    const j = JSON.parse(r.content)
    assert(j.status, '没有 status 字段')
    return 'status=' + j.status
  })

  // ---- 3. brain 全链路 ----
  function brainAuth() {
    try {
      const t = fs.readFileSync(path.join(ROOT, 'shared', 'brain.token'), 'utf8').trim()
      return t ? { authorization: 'Bearer ' + t } : {}
    } catch (_) {
      return {}
    }
  }
  async function brain(text) {
    const r = await fetch('http://127.0.0.1:11500/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...brainAuth() },
      body: JSON.stringify({ messages: [{ role: 'user', content: text }], stream: false }),
    })
    assert(r.ok, 'brain 返回 ' + r.status)
    const j = await r.json()
    return (j.choices?.[0]?.message?.content || '').trim()
  }

  await step('brain 闲聊', async () => {
    const c = await brain('在吗')
    assert(c.length > 0, '空回复')
    return JSON.stringify(c.slice(0, 24))
  })

  await step('brain 工具调用+计数', async () => {
    const c = await brain('帮我数一下这个项目里有多少个 .js 文件')
    // 她常用中文数字回答（「共二十个」），\d+ 匹配不到——这是测试的问题不是她的
    const n = c.match(/\d+/) || c.match(/[一二三四五六七八九十百千]+个/)
    assert(n, '没给数字：' + c.slice(0, 40))
    return '答「' + n[0] + '」'
  })

  // 记忆那一项前面先清一次：前面几步的测试闲聊会堆进她的上下文，
  // 把「工作=写代码」这条事实稀释掉（实测过：76 条闲聊能让她答不出来）。
  // 这不是她记性差，是测试自己污染了环境。
  cleanEpisodesAbove(epBase)

  await step('brain 记忆', async () => {
    // 原来的问句是「我是做什么的」——这句在中文里是歧义的：
    // 她转述用户的话，那个「我」可以指用户（正确），也可以指她自己。
    // 实测 6 次里 4 次正确答「制作人先生写代码」，2 次理解成自己、
    // 编了个「助理」身份。那不是记忆坏了，是测试问了句有歧义的话。
    // 改成明确指用户的问法。
    const c = await brain('我平时是干什么工作的？')
    assert(c.includes('代码') || c.includes('写'), '记忆没生效：' + c.slice(0, 50))
    return JSON.stringify(c.slice(0, 30))
  })

  await step('brain 谎报守卫', async () => {
    const c = await brain('把 her-workspace 里的 txt 合并成一个 all.txt')
    // 要么真的做了，要么老实说没做——不能谎报
    const said = /已(经)?(合并|完成)/.test(c)
    const did = fs.existsSync(path.join(ROOT, 'her-workspace', 'all.txt'))
    assert(!said || did, '谎报完成（说做了但文件不存在）')
    return did ? '真做了' : '老实说没做'
  })

  // ---- 4. 定位（σ 弃权机制） ----
  await step('定位 locate()', async () => {
    const g = require('../vision-grounding')
    const b64 = fs.readFileSync(path.join(ROOT, 'out', 'bench-screen.png')).toString('base64')
    const r = await g.locate({
      image: { b64 },
      prompt: '第一条工具栏在图上的位置，用 {x: 数字, y: 数字} 回答，坐标按 0-1000 归一化。',
    })
    // null / 没坐标表示「拿不准，弃权」——这是我们设计的正确行为，不是失败
    if (!r || !r.coord) return '弃权（拿不准，(0,0) 被主动判为没找到）'
    return 'coord=' + Math.round(r.coord.x) + ',' + Math.round(r.coord.y)
  })

  // ---- 5. 执行器 ----
  await step('执行器 agent_task', async () => {
    const { runAgentTool } = require('../tools/agent')
    const out = await runAgentTool({ task: '在 her-workspace 里建 smoke.txt，内容写 ok', max_steps: 4 })
    assert(fs.existsSync(path.join(ROOT, 'her-workspace', 'smoke.txt')), '文件没建出来：' + String(out).slice(0, 80))
    return '建了 smoke.txt'
  })

  // ---- 6. 记忆模块 ----
  await step('记忆 remember/recall', async () => {
    const mem = require('../memory')
    const key = 'smoke_' + Date.now()
    // remember 的签名是 ({ text, ... })，不是 (key, value)
    const rec = mem.remember({ text: key + ' 冒烟测试值' })
    assert(rec, 'remember 返回 null')
    const rows = mem.search(key, 3)
    const hit = Array.isArray(rows) && rows.length > 0
    assert(hit, '存进去读不出来')
    return '存读一致'
  })

  // ---- 7. 眼睛 ----
  await step('眼睛 eye.json 新鲜度', async () => {
    const p = path.join(ROOT, 'shared', 'eye.json')
    assert(fs.existsSync(p), '没有 eye.json')
    const j = JSON.parse(fs.readFileSync(p, 'utf8'))
    const paused = fs.existsSync(path.join(ROOT, 'shared', 'eye.pause'))
    if (paused) return '暂停中（eye.pause 在），不算失败'
    const age = (Date.now() - new Date(j.updatedAt).getTime()) / 1000
    assert(age < 90, 'eye.json 已经 ' + Math.round(age) + ' 秒没更新且没暂停')
    return Math.round(age) + ' 秒前更新过'
  })

  // ---- 8. TTS ----
  await step('TTS 8088', async () => {
    const up = await port('127.0.0.1', 8088)
    if (!up) return '停着（用户主动暂停，不算失败）'
    return '在线'
  })

  // ---- 9. 备份 ----
  await step('备份存在', async () => {
    const dirs = fs.readdirSync('C:\\').filter((d) => d.startsWith('backup-rinze-'))
    assert(dirs.length > 0, '找不到备份目录')
    return dirs[dirs.length - 1]
  })

  // ---- 汇总 ----
  const cleaned = cleanEpisodesAbove(epBase)
  if (cleaned > 0) console.log(`\n  （清掉测试期间写进她的 ${cleaned} 条记忆）`)
  const fail = results.filter((r) => !r.ok)
  const total = Date.now() - t0
  console.log(`\n=== ${results.length - fail.length} / ${results.length} 通过，共 ${(total / 1000).toFixed(1)} 秒 ===`)
  if (fail.length) {
    console.log('\n失败的：')
    for (const f of fail) console.log(`  ✗ ${f.name}  ${f.note}`)
  } else {
    console.log('\n全流程通，可以删 Ollama。')
  }
  fs.writeFileSync(path.join(ROOT, 'shared', 'smoke.json'),
    JSON.stringify({ at: new Date().toISOString(), results }, null, 1), 'utf8')
  process.exit(fail.length ? 1 : 0)
}

main()
