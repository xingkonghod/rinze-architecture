'use strict'
// 记忆：让「今天说的事，明天她记得」。
//
// 存储：本地 SQLite（data/rinze.db），Node 24 内置 node:sqlite，不装依赖。
//
// 分层（对应 docs/ARCHITECTURE.md 的设计，实现上简化成四张表）：
//   episodes   情节：带时间的一句话事件（对话、提醒、她的主动行为）
//   facts      语义：稳定事实（称呼、生日、工作、喜好…）
//   bond       关系：熟悉度、对话轮数、情绪
//   daily      每日摘要
//
// 两个关键设计：
//   1. **每条记忆带 source**。论文（MemCut / 记忆投毒）指出：从网页、屏幕里吸进来的
//      内容一旦进长期记忆，就变成对未来决策的持久影响。所以 source 必须是
//      user_said > tool > screen_seen / web_fetched，检索时按来源加权，
//      且「看到的内容」永远不当事实陈述。
//   2. **中文检索靠插空格**。FTS5 的 unicode61 不认识中文分词（整句一个 token），
//      trigram 又要求 ≥3 字。所以入库时把每个汉字之间插空格，
//      查询时把中文词拆成短语（"今天" -> "今 天"），效果稳定且零依赖。

const fs = require('node:fs')
const path = require('node:path')

const { ROOT, SHARED } = require('./lib')

const DB_DIR = path.join(ROOT, 'data')
// 允许用环境变量换库，测试才能不碰真数据。
// 踩过的坑：测试直接写 data/rinze.db，污染了记忆库，
// 导致「我是做什么的」被记成情节、下次提问又被召回，形成自污染。
const DB_FILE = process.env.RINZE_DB
  ? path.resolve(process.env.RINZE_DB)
  : path.join(DB_DIR, 'rinze.db')

// 来源可信度：用户亲口说的最高，网页/屏幕最低
const SOURCE_TRUST = {
  user_said: 1.0,
  user_action: 0.9,
  rinze_said: 0.7,
  tool: 0.8,
  inferred: 0.5,
  screen_seen: 0.3,
  web_fetched: 0.2,
}

let _db = null

function indexForm(t) {
  return String(t || '')
    .replace(/[\u4e00-\u9fff]/g, (c) => ' ' + c + ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function queryForm(q) {
  const t = String(q || '').trim()
  if (!t) return ''
  if (/^[\u4e00-\u9fff]+$/.test(t)) {
    // 中文：按字拆成短语
    return '"' + t.split('').join(' ') + '"'
  }
  return indexForm(t)
}

function open() {
  if (_db) return _db
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true })
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(DB_FILE)
  db.exec('PRAGMA journal_mode = WAL')

  // 迁移：早期版本把 episodes_fts 建成普通表（MATCH 无效），
  // 后来又需要 eid 列才能把命中项映射回 episodes。两种情况都重建。
  try {
    const t = db.prepare("SELECT type FROM sqlite_master WHERE name='episodes_fts'").get()
    if (t && t.type === 'table') {
      db.exec('DROP TABLE episodes_fts')
    } else if (t) {
      const cols = db.prepare('PRAGMA table_info(episodes_fts)').all().map((x) => x.name)
      if (!cols.includes('eid')) db.exec('DROP TABLE episodes_fts')
    }
  } catch (_) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS episodes (
      id INTEGER PRIMARY KEY,
      ts TEXT NOT NULL,
      kind TEXT,
      who TEXT,
      summary TEXT,
      detail TEXT,
      source TEXT DEFAULT 'user_said',
      importance INTEGER DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_ep_ts ON episodes(ts);
    CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(body, idx, eid UNINDEXED, tokenize='unicode61');
    CREATE TABLE IF NOT EXISTS facts (
      key TEXT PRIMARY KEY,
      value TEXT,
      confidence REAL DEFAULT 1.0,
      source TEXT DEFAULT 'user_said',
      first_seen TEXT,
      last_seen TEXT
    );
    CREATE TABLE IF NOT EXISTS bond (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      first_met TEXT,
      last_talk TEXT,
      turns INTEGER DEFAULT 0,
      familiarity REAL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS daily (
      day TEXT PRIMARY KEY,
      summary TEXT,
      turns INTEGER DEFAULT 0,
      raw TEXT,
      generated TEXT,
      confidence REAL
    );
  `)
  // 索引回填：episodes 和 episodes_fts 数量不一致时重建索引。
  // （老版本把 FTS 建成普通表会被迁移掉、导入历史数据后也会走到这里。）
  try {
    const nFts = db.prepare('SELECT COUNT(*) c FROM episodes_fts').get().c
    const nEp = db.prepare('SELECT COUNT(*) c FROM episodes').get().c
    if (nFts !== nEp) {
      db.exec('DELETE FROM episodes_fts')
      const ins = db.prepare('INSERT INTO episodes_fts(body, idx, eid) VALUES (?, ?, ?)')
      for (const e of db.prepare('SELECT id, summary, detail FROM episodes').all()) {
        const body = `${e.summary || ''} ${e.detail || ''}`.slice(0, 4000)
        ins.run(body, indexForm(body).slice(0, 8000), e.id)
      }
    }
  } catch (_) {}

  _db = db
  return db
}

function nowIso() {
  return new Date().toISOString()
}

// ---------------- 写 ----------------

function remember({ text, summary, kind = 'chat', who = 'user', source = 'user_said', importance = 1 }) {
  const t = String(text || '').trim()
  if (!t) return null
  const db = open()
  const ts = nowIso()
  const s = String(summary || t.slice(0, 80)).trim()
  const r = db
    .prepare('INSERT INTO episodes(ts, kind, who, summary, detail, source, importance) VALUES (?,?,?,?,?,?,?)')
    .run(ts, kind, who, s, t.slice(0, 4000), source, importance)
  const id = Number(r.lastInsertRowid)
  // 正文和概括都进索引，一并记下 episode id 供检索时回查
  db.prepare('INSERT INTO episodes_fts(body, idx, eid) VALUES (?, ?, ?)').run(
    `${s} ${t}`.slice(0, 4000),
    indexForm(`${s} ${t}`).slice(0, 8000),
    id,
  )
  return id
}

function setFact(key, value, { source = 'user_said', confidence = 1.0 } = {}) {
  const k = String(key || '').trim()
  const v = String(value ?? '').trim()
  if (!k || !v) return false
  const db = open()
  const now = nowIso()
  const old = db.prepare('SELECT first_seen FROM facts WHERE key = ?').get(k)
  db.prepare(
    `INSERT INTO facts(key, value, confidence, source, first_seen, last_seen)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, confidence=excluded.confidence,
       source=excluded.source, last_seen=excluded.last_seen`,
  ).run(k, v, confidence, source, old?.first_seen || now, now)
  return true
}

function update(id, { summary, text, importance } = {}) {
  const n = Number(id)
  if (!Number.isFinite(n)) return { ok: false, reason: '没有指定要改哪一条（id）' }
  const db = open()
  const row = db.prepare('SELECT * FROM episodes WHERE id = ?').get(n)
  if (!row) return { ok: false, reason: `第 ${n} 条不存在` }

  const nowText = text != null ? String(text).slice(0, 4000) : row.detail
  const nowSummary = summary != null ? String(summary).trim() : row.summary
  const nowImp = importance != null ? Number(importance) : row.importance

  db.prepare('UPDATE episodes SET summary = ?, detail = ?, importance = ? WHERE id = ?')
    .run(nowSummary, nowText, nowImp, n)

  // 索引要跟着换。不换的话旧词还能搜到，等于「改了没改干净」。
  db.prepare('DELETE FROM episodes_fts WHERE eid = ?').run(n)
  db.prepare('INSERT INTO episodes_fts(body, idx, eid) VALUES (?, ?, ?)').run(
    `${nowSummary} ${nowText}`.slice(0, 4000),
    indexForm(`${nowSummary} ${nowText}`).slice(0, 8000),
    n,
  )

  const check = db.prepare('SELECT summary, detail FROM episodes WHERE id = ?').get(n)
  const idxOk = db.prepare('SELECT COUNT(*) c FROM episodes_fts WHERE eid = ?').get(n).c === 1
  return {
    ok: true,
    id: n,
    before: { summary: row.summary, detail: String(row.detail).slice(0, 100) },
    after: { summary: check.summary, detail: String(check.detail).slice(0, 100) },
    indexOk: idxOk,
  }
}

function forget(id, { verify = true } = {}) {
  // MemCut（2610.21405）的要点：删除不丢人，删了没删干净才丢人。
  // 所以这里删完当场回查：主表、索引各查一次，把结果一起回报。
  const n = Number(id)
  if (!Number.isFinite(n)) return { ok: false, reason: '没有指定要删哪一条（id）' }
  const db = open()
  const row = db.prepare('SELECT id, summary FROM episodes WHERE id = ?').get(n)
  if (!row) return { ok: false, reason: `第 ${n} 条不存在（可能已经删过）` }

  db.prepare('DELETE FROM episodes_fts WHERE eid = ?').run(n)
  db.prepare('DELETE FROM episodes WHERE id = ?').run(n)

  if (!verify) return { ok: true, id: n, summary: row.summary }

  const stillRow = db.prepare('SELECT COUNT(*) c FROM episodes WHERE id = ?').get(n).c
  const stillIdx = db.prepare('SELECT COUNT(*) c FROM episodes_fts WHERE eid = ?').get(n).c
  return {
    ok: stillRow === 0 && stillIdx === 0,
    id: n,
    summary: row.summary,
    verified: { row: stillRow, index: stillIdx },
  }
}

// 批量忘：他说「把关于 X 的都忘掉」时用。
// 先列出候选，再逐条删，删完统一验证——不静默删一堆。
function forgetMatching(query, { limit = 20, dryRun = true } = {}) {
  const hits = search(query, { limit })
  if (dryRun) {
    return { ok: true, dryRun: true, candidates: hits.map((h) => ({ id: h.id, summary: h.summary })) }
  }
  const removed = []
  const failed = []
  for (const h of hits) {
    const r = forget(h.id, { verify: true })
    if (r.ok) removed.push({ id: h.id, summary: h.summary })
    else failed.push({ id: h.id, reason: r.reason || '验证没通过' })
  }
  return { ok: failed.length === 0, removed, failed }
}

function forgetFact(key) {
  const k = String(key || '').trim()
  if (!k) return { ok: false, reason: '没有指定要删哪条事实' }
  const db = open()
  const row = db.prepare('SELECT key, value FROM facts WHERE key = ?').get(k)
  if (!row) return { ok: false, reason: `没有「${k}」这条事实` }
  db.prepare('DELETE FROM facts WHERE key = ?').run(k)
  const left = db.prepare('SELECT COUNT(*) c FROM facts WHERE key = ?').get(k).c
  return { ok: left === 0, key: k, value: row.value, verified: left }
}

function touchBond({ talk = true } = {}) {
  const db = open()
  const now = nowIso()
  const row = db.prepare('SELECT * FROM bond WHERE id = 1').get()
  if (!row) {
    db.prepare('INSERT INTO bond(id, first_met, last_talk, turns, familiarity) VALUES (1,?,?,?,?)')
      .run(now, now, talk ? 1 : 0, 0.02)
    return
  }
  const turns = (row.turns || 0) + (talk ? 1 : 0)
  // 熟悉度缓慢上升，封顶 1
  const fam = Math.min(1, (row.familiarity || 0) + (talk ? 0.01 : 0))
  db.prepare('UPDATE bond SET last_talk=?, turns=?, familiarity=? WHERE id=1').run(now, turns, fam)
}

function bumpDaily(day) {
  const db = open()
  const d = day || new Date().toISOString().slice(0, 10)
  db.prepare(
    `INSERT INTO daily(day, turns) VALUES (?, 1)
     ON CONFLICT(day) DO UPDATE SET turns = turns + 1`,
  ).run(d)
}

// ---------------- 读 ----------------

function trustOf(source) {
  return SOURCE_TRUST[source] ?? 0.5
}

// 检索打分：relevance + recency + importance（Generative Agents 2304.03442 的做法）。
//
// 为什么改：原来只排 `importance × trust`，两件事都缺——
//   · 没有 recency：三周前的闲聊和昨天的约定权重一样
//   · 没用 bm25：FTS 只当筛选器，命中质量没参与排序
//
// 论文的做法是把三项各自 min-max 归一化到 [0,1] 再加权相加：
//   · relevance  = bm25 分数（FTS5 返回负数，越负越相关）
//   · recency    = 0.995 ^ 小时数（论文用的衰减常数）
//   · importance = 库里存的 importance 字段（1 是默认）
// trust（来源可信度）不进加法，当乘数用——网页抓来的内容整体压一档。
const RECENCY_DECAY = Number(process.env.RINZE_RECENCY_DECAY || 0.995)
const W_REL = Number(process.env.RINZE_W_REL || 1.0)
const W_REC = Number(process.env.RINZE_W_REC || 1.0)
const W_IMP = Number(process.env.RINZE_W_IMP || 0.7)

function minmax(vals) {
  const lo = Math.min(...vals)
  const hi = Math.max(...vals)
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi - lo < 1e-9) {
    // 全部一样时给 0.5，别让这一项把排序拉向极端
    return vals.map(() => 0.5)
  }
  return vals.map((v) => (v - lo) / (hi - lo))
}

function hoursSince(ts) {
  const t = Date.parse(String(ts || ''))
  if (!Number.isFinite(t)) return 24 * 365 // 时间读不出来就当很久以前
  return Math.max(0, (Date.now() - t) / 3600000)
}

function search(query, { limit = 6 } = {}) {
  if (limit <= 0) return []

  const q = queryForm(query)
  if (!q) return []
  const db = open()
  try {
    // 多取一些候选，打分之后再截断
    const rows = db
      .prepare('SELECT eid, bm25(episodes_fts) AS score FROM episodes_fts WHERE episodes_fts MATCH ? LIMIT ?')
      .all(q, Math.max(limit * 6, 24))

    const byId = new Map()
    for (const r of rows) {
      const eid = Number(r.eid)
      if (!eid) continue
      const prev = byId.get(eid)
      // 同一条可能在正文和概括里各命中一次，取更相关的（bm25 更负）
      if (!prev || Number(r.score) < prev.score) byId.set(eid, { eid, score: Number(r.score) })
    }
    if (!byId.size) return []

    const cands = []
    for (const { eid, score } of byId.values()) {
      const hit = db.prepare('SELECT * FROM episodes WHERE id = ?').get(eid)
      if (!hit) continue
      cands.push({
        row: hit,
        rel: -score, // bm25 越负越相关，取反
        recency: Math.pow(RECENCY_DECAY, hoursSince(hit.ts)),
        imp: Number(hit.importance || 1),
      })
    }
    if (!cands.length) return []

    const normRel = minmax(cands.map((c) => c.rel))
    const normRec = minmax(cands.map((c) => c.recency))
    const normImp = minmax(cands.map((c) => c.imp))

    const scored = cands.map((c, i) => {
      const trust = trustOf(c.row.source)
      const base = W_REL * normRel[i] + W_REC * normRec[i] + W_IMP * normImp[i]
      return { row: c.row, trust, score: base * trust, parts: { rel: normRel[i], rec: normRec[i], imp: normImp[i] } }
    })
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, limit).map((s) => {
      const row = s.row
      row._trust = s.trust
      row._score = Number(s.score.toFixed(4))
      row._parts = s.parts
      return row
    })
  } catch (_) {
    return []
  }
}

// 按时间范围取情节（recap 用）。搜索适合「找某件事」，不适合「今天都聊了什么」。
function between(fromIso, toIso, limit = 200) {
  if (limit <= 0) return []
  const db = open()
  return db
    .prepare('SELECT * FROM episodes WHERE ts >= ? AND ts < ? ORDER BY ts ASC LIMIT ?')
    .all(fromIso, toIso, limit)
}

function recent(n = 8) {
  const db = open()
  return db.prepare('SELECT * FROM episodes ORDER BY ts DESC LIMIT ?').all(n)
}

function facts(limit = 30) {
  const db = open()
  return db.prepare('SELECT * FROM facts ORDER BY last_seen DESC LIMIT ?').all(limit)
}

function bond() {
  const db = open()
  return db.prepare('SELECT * FROM bond WHERE id = 1').get() || null
}

// ---------------- 给提示词用的上下文 ----------------

// 从一句话里抽检索词：中文取二字组合，英文取长一点的词。
// 直接拿整句去 MATCH 是匹配不到的（整句当成一个短语）。
// 这些词几乎每句话都有，拿去检索只会捞到无关的旧事。
// 实测：「我们今天都聊了什么」抽出 我们/今天/聊了/什么，结果匹配到一堆废话。
const STOP_BIGRAMS = new Set([
  '我们', '你们', '他们', '今天', '明天', '昨天', '现在', '刚才', '什么', '怎么',
  '为什', '什幺', '可以', '能不', '不是', '这个', '那个', '这样', '那样', '一个',
  '一下', '还是', '就是', '但是', '因为', '所以', '如果', '时候', '知道', '觉得',
  '没有', '已经', '还有', '然后', '就是', '这样', '那样', '东西', '事情',
])

function keywords(text, cap = 8) {
  const t = String(text || '')
  const out = []
  const seen = new Set()
  const push = (w) => {
    const k = w.toLowerCase()
    if (!w || seen.has(k) || STOP_BIGRAMS.has(w) || out.length >= cap) return
    seen.add(k)
    out.push(w)
  }
  for (const run of t.match(/[\u4e00-\u9fff]+/g) || []) {
    if (run.length === 1) push(run)
    for (let i = 0; i + 2 <= run.length; i++) push(run.slice(i, i + 2))
  }
  for (const w of t.match(/[A-Za-z][A-Za-z0-9_-]{2,}/g) || []) push(w)
  return out
}

// ---------------- 查询扩展（2026-11-01） ----------------
//
// 问题：search() 是 BM25，**必须词面命中**才能召回。
// 用户说「上次那个好吃的东西」，而记忆里写的是「玉子烧配饭团」——
// 二元组切出来的「好吃」「吃的」「东西」一个都命中不了。
//
// 解法：让本地模型把模糊说法扩成几个具体词，再拿这些词去搜。
// 这是语义检索最便宜的替代——不上向量、不加基础设施、不动显存。
//
// 成本控制：只在「模糊指代」时才调用模型（几个特征词 + 句子短）。
// 普通问句（「现在几点」「帮我数文件」）走原路，零额外开销。

const VAGUE_MARKERS = ['上次', '上回', '之前', '那次', '那个', '那件', '东西', '玩意儿', '说过的', '提过的', '好像']

function needsExpansion(text) {
  const t = String(text || '').trim()
  if (!t) return false
  if (t.length > 30) return false // 长句自带足够关键词
  return VAGUE_MARKERS.some((m) => t.includes(m))
}

/**
 * 把模糊说法扩成具体关键词。失败返回空数组，调用方照常走原路。
 * @param {string} query
 * @param {object} llm  llm.js 的实例（不传就返回空）
 * @returns {Promise<string[]>}
 */
async function expandQuery(query, llm) {
  if (!llm) return []
  const schema = {
    type: 'object',
    properties: {
      keywords: {
        type: 'array',
        items: { type: 'string' },
        description: '3 到 5 个可能出现在原始记录里的具体名词或动词，每个 2-6 个字',
      },
    },
    required: ['keywords'],
    additionalProperties: false,
  }
  try {
    const out = await llm.chat({
      messages: [
        {
          role: 'system',
          content:
            '你要把一句模糊的话扩成检索关键词。\n' +
            '规则：\n' +
            '- 只输出名词或动词，不要整句\n' +
            '- 想的是「原始记录里可能怎么写」，不是「怎么回答他」\n' +
            '- 3 到 5 个，每个 2-6 个字\n' +
            '- 不要重复原句里已有的词',
        },
        { role: 'user', content: String(query || '') },
      ],
      schema,
      temperature: 0,
      maxTokens: 120,
    })
    const j = JSON.parse(out.content)
    const list = Array.isArray(j.keywords) ? j.keywords : []
    const q = String(query || '')
    return list
      .map((k) => String(k || '').trim())
      .filter((k) => k.length >= 2 && k.length <= 8 && !q.includes(k))
      .slice(0, 5)
  } catch (_) {
    return []
  }
}

/**
 * 先按原句关键词搜；不够再用扩展词补。
 * 返回合并去重后的结果（不排序——排序交给调用方，它知道 trust/importance）。
 */
function searchWithExtra(query, extra, { limit = 4 } = {}) {
  const seen = new Set()
  const hits = []
  const push = (e) => {
    if (!e || seen.has(e.id)) return
    seen.add(e.id)
    hits.push(e)
  }
  for (const kw of keywords(query)) {
    for (const e of search(kw, { limit: 3 })) push(e)
    if (hits.length >= limit) break
  }
  // 词面没搜够才用扩展词补——扩展是兜底，不是每次都跑
  if (hits.length < 2 && Array.isArray(extra)) {
    for (const kw of extra) {
      for (const e of search(kw, { limit: 2 })) push(e)
      if (hits.length >= limit) break
    }
  }
  return hits
}

// ---------------- 重排式检索（2026-11-01） ----------------
//
// 为什么不是「生成关键词」：
//   第一版让模型把「上次那个好吃的东西」扩成检索词，实测它给的是
//   「食物名称 / 品尝记录 / 记忆片段 / 味觉回忆 / 过往饮食」——
//   **全是抽象分类，不是「玉子烧」「饭团」这种能命中的具体词。**
//   4B 在「凭空想具体名词」这件事上不可靠。
//
// 换成重排：把最近的若干条记录**原文摆给它看**，让它挑相关的。
// 它只需要判「这条和这个问题有没有关系」，不需要生成——这个它做得好。
// 实测 3 条候选里能正确挑出「玉子烧配饭团」。
//
// 代价：一次模型调用（候选 20 条摘要约 600 字符）。只在 needsExpansion 为真时跑。

/**
 * 从候选里挑出和 query 相关的。失败返回空数组（调用方照常走原路）。
 * @param {string} query
 * @param {Array} candidates  形如 [{id, summary, ts}]
 * @param {object} llm
 * @returns {Promise<number[]>} 选中的 id
 */
async function rerank(query, candidates, llm) {
  if (!llm || !Array.isArray(candidates) || candidates.length < 2) return []
  const list = candidates
    .map((c, i) => i + 1 + '. [' + String(c.ts || '').slice(5, 10) + '] ' + String(c.summary || '').slice(0, 60))
    .join('\n')
  const schema = {
    type: 'object',
    properties: {
      picks: {
        type: 'array',
        items: { type: 'integer' },
        description: '相关记录的编号（1 起）。没有相关的就空数组。',
      },
    },
    required: ['picks'],
    additionalProperties: false,
  }
  try {
    const out = await llm.chat({
      messages: [
        {
          role: 'system',
          content:
            '判断下面哪几条记录和这个问题相关。\n' +
            '规则：\n' +
            '- 只输出编号，不要解释\n' +
            '- 宁可少选，不要多选\n' +
            '- 一条都不相关就输出空数组',
        },
        { role: 'user', content: '问题：' + String(query || '') + '\n\n记录：\n' + list },
      ],
      schema,
      temperature: 0,
      maxTokens: 80,
    })
    const j = JSON.parse(out.content)
    const picks = Array.isArray(j.picks) ? j.picks : []
    return picks
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= candidates.length)
      .map((n) => candidates[n - 1].id)
      .slice(0, 4)
  } catch (_) {
    return []
  }
}

// ---------------- 幻觉式回忆 + 双信号门控（2026-11-01） ----------------
//
// 思路：不要求精确存原文，而是让她**用自己的话重建**。人的记忆本来就是重建的。
// 但重建会漂移，所以要门控。
//
// 实测（2026-11-01，最不自信的 5 个 token 平均 logprob）：
//
//   A 忠实复述        worst-5  0.000   新细节: 无
//   B 邀请添油加醋     worst-5 -1.527   新细节: 日,点    <- 真编了
//   C 逼它编          worst-5 -1.164   新细节: 点       <- 但它诚实拒绝了
//
// **光看置信度会误判 C**：诚实拒绝和添油加醋都在 -1.2 附近。
// 所以两个信号一起：① 置信度低（说明在生成不是复制）
// ② 冒出原文没有的「具体性词」（时间/地点/颜色/数量）。
// 两条都成立才判漂移，退回原文。
//
// 和每日摘要那次同一个教训：生成任务的基线置信度本来就低，
// 回忆任务的阈值（-0.4）不能直接搬过来。

const DRIFT_CONF = Number(process.env.RINZE_RECALL_CONF || -1.0)

const CONCRETE_WORDS = [
  '月', '日', '号', '点', '钟', '分钟', '小时', '星期',
  '早上', '上午', '中午', '下午', '傍晚', '晚上', '深夜', '凌晨',
  '厨房', '客厅', '卧室', '书房', '阳台', '餐桌', '书桌', '沙发',
  '红色', '蓝色', '绿色', '黄色', '白色', '黑色', '深色', '浅色',
  '一杯', '两杯', '三个', '两个', '几个',
]

function newConcreteWords(text, sources) {
  const t = String(text || '')
  const src = Array.isArray(sources) ? sources.join('\n') : String(sources || '')
  return CONCRETE_WORDS.filter((w) => t.includes(w) && !src.includes(w))
}

/**
 * 用她自己的话回忆指定的几条，并用双信号判断这次回忆靠不靠得住。
 * @returns {Promise<{text:string, mode:'recall'|'raw', conf:number|null, drifted:string[]}>}
 */
async function reconstructMemory(query, episodes, llm) {
  const eps = Array.isArray(episodes) ? episodes.filter((e) => e && e.summary) : []
  const rawText = eps.map((e) => String(e.summary || '').slice(0, 80)).join('；')
  if (!eps.length) return { text: '', mode: 'raw', conf: null, drifted: [] }
  if (!llm) return { text: rawText, mode: 'raw', conf: null, drifted: [] }

  const sources = eps.map((e) => String(e.detail || e.summary || ''))
  const srcBlock = eps
    .map((e, i) => i + 1 + '. ' + String(e.detail || e.summary || '').slice(0, 200))
    .join('\n')

  let out
  try {
    out = await llm.chatLogprobs({
      messages: [
        {
          role: 'system',
          content:
            '你要把下面这些记录概括成一两句「我想起的事」。\n' +
            '规则：\n' +
            '- 写的是记录里的内容，不是回答提问的人\n' +
            '- 只写记录里有的，不要补充时间、地点、颜色、数量这类细节\n' +
            '- 记录里没有就说「记不清」\n' +
            '- 不超过 60 个字',
        },
        // 关键：用户的原话只作为「他想问什么」的背景，**不能当任务指令**。
        // 第一版直接把用户原句放在「问题：」后面，结果问「你还记得我之前说过
        // 什么吗」时它答「记得。」——把回忆任务理解成了回答是非题。
        // 任务指令必须固定，问句只作上下文。
        {
          role: 'user',
          content:
            '他想问的是：' + String(query || '') + '\n\n记录：\n' + srcBlock + '\n\n请概括这些记录里我该想起什么。',
        },
      ],
      temperature: 0.2,
      maxTokens: 120,
    })
  } catch (_) {
    return { text: rawText, mode: 'raw', conf: null, drifted: [] }
  }

  const text = String(out.content || '').trim()
  if (!text) return { text: rawText, mode: 'raw', conf: null, drifted: [] }

  const conf = worstLogprob(out.logprobs)
  const drifted = newConcreteWords(text, sources)
  const lowConf = conf != null && conf < DRIFT_CONF
  if (lowConf && drifted.length) return { text: rawText, mode: 'raw', conf, drifted }
  return { text, mode: 'recall', conf, drifted }
}

// 返回要注入系统提示的文本块。刻意保持短：上下文已经紧（6144），
// 记忆只能占一小块，选最相关的几条而不是全倒进去。
// ---------------- 记忆压力与整理（MemGPT 2310.08560） ----------------
//
// 设计取舍：
//   不做「让模型自己决定何时压缩」——4B 不可靠，它会一直说"还够"。
//   改成**按量触发**：未摘要的字符数超阈值就压，压到阈值以下为止。
//   压的时候也不需要模型：把每天各条 episode 的 summary 拼起来就是当天摘要。
//   拼比"生成摘要"糙，但确定性、不花钱、不会编。

const PRESSURE_WARN = Number(process.env.RINZE_MEM_WARN || 12000)   // 字符
const PRESSURE_HARD = Number(process.env.RINZE_MEM_HARD || 24000)

/**
 * 当前记忆压力。
 * @returns {{chars:number, episodes:number, level:'ok'|'warn'|'hard', notes:string[]}}
 */
function pressure() {
  const db = open()
  const row = db
    .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(summary) + LENGTH(COALESCE(detail, ''))), 0) AS chars FROM episodes`)
    .get()
  const chars = Number(row.chars || 0)
  const episodes = Number(row.n || 0)
  let level = 'ok'
  if (chars >= PRESSURE_HARD) level = 'hard'
  else if (chars >= PRESSURE_WARN) level = 'warn'
  const notes = []
  if (level !== 'ok') {
    notes.push(`记忆里有 ${episodes} 条、约 ${chars} 字符没整理（阈值 ${level === 'hard' ? PRESSURE_HARD : PRESSURE_WARN}）`)
    notes.push('需要把较早的内容压成每日摘要，只保留要点')
  }
  return { chars, episodes, level, notes }
}

/**
 * 把 beforeDays 天之前的 episodes 压成每日摘要。
 * 每天生成一条 daily.summary（各条 summary 去重后用 · 连起来），
 * 然后把那些 episode 的 detail 清空、summary 截短，省空间但不丢"那天聊过什么"。
 *
 * 为什么保留 episode 不删：删了就再也查不到细节了。
 * 清空 detail 已经能省 90% 的字符，够用。
 */
function consolidate({ beforeDays = 2, maxSummaryChars = 600 } = {}) {
  const db = open()
  const cutoff = new Date(Date.now() - beforeDays * 86400000).toISOString()
  const rows = db
    .prepare(`SELECT id, ts, summary, detail FROM episodes WHERE ts < ? AND LENGTH(COALESCE(detail, '')) > 0 ORDER BY ts`)
    .all(cutoff)
  if (!rows.length) return { days: 0, episodes: 0, freed: 0 }

  const byDay = new Map()
  for (const r of rows) {
    const day = String(r.ts).slice(0, 10)
    if (!byDay.has(day)) byDay.set(day, [])
    byDay.get(day).push(r)
  }

  let freed = 0
  const upd = db.prepare('UPDATE episodes SET summary = ?, detail = NULL WHERE id = ?')
  const upDaily = db.prepare(
    `INSERT INTO daily(day, summary, turns) VALUES (?, ?, ?)
     ON CONFLICT(day) DO UPDATE SET summary = COALESCE(daily.summary, '') || CASE WHEN COALESCE(daily.summary,'') = '' THEN '' ELSE ' / ' END || excluded.summary`,
  )
  for (const [day, items] of byDay) {
    const parts = []
    const seen = new Set()
    for (const it of items) {
      const s = String(it.summary || '').trim()
      if (!s || seen.has(s)) continue
      seen.add(s)
      parts.push(s)
    }
    let sum = parts.join(' · ')
    if (sum.length > maxSummaryChars) sum = sum.slice(0, maxSummaryChars) + '…'
    upDaily.run(day, sum || '(这一天没有留下摘要)', items.length)
    // 顺手导出这一天的 Markdown。
    // consolidate 处理的是老数据——不在这里导出，那些天永远不会
    // 有可读备份（writeDaily 只在当天算摘要时才跑）。
    try {
      exportDay(day)
    } catch (_) {}
    for (const it of items) {
      const before = (String(it.summary || '').length + String(it.detail || '').length)
      const short = String(it.summary || '').slice(0, 80)
      upd.run(short, it.id)
      freed += before - short.length
    }
  }
  return { days: byDay.size, episodes: rows.length, freed }
}

// ---------------- 每日摘要（生成版 + logprob 门控） ----------------
//
// 原来 consolidate() 是把各条 summary 用『 · 』拼起来：确定、不花钱、不会编，
// 但读起来是碎片，不是"这一天"。
//
// 现在加一层：让本地模型写两三句话概括。引入编造风险，
// 所以接上 2026-10-28 测出来的门控（worst-5 的 logprob，AUC 0.92）：
//   高置信 → 当可信摘要用
//   低置信 → 只留作草稿，正文仍然用拼接版
//
// **拼接版永远保留在 raw 列**：它零推理，可以当最后的事实。
// 生成版只是视图，坏了能扔。

const DAILY_SYS =
  '你要把一天里发生的事压成两三句话。\n' +
  '规则：\n' +
  '- 只写原始记录里有的，不要补充、不要推测、不要美化\n' +
  '- 用第三人称说她做了什么、说了什么\n' +
  '- 不写"这一天很充实"这种空话\n' +
  '- 总共不超过 80 个字'

// 阈值必须**按任务**标定，不能跨任务复用。
//
// 2026-10-28 那次测量是「回忆」任务：真回忆 worst-5 约 -0.09，编造约 -0.40。
// 但写摘要属于「生成」任务——模型在组新句子，每个 token 的置信度天生更低。
// 实测一段完全忠实的摘要拿到 -0.82，用回忆的 -0.6 会被误判成不可信。
//
// 所以这里放宽到 -1.2。这是经验值，没有像回忆那组做过 AUC 标定，
// 所以低置信时不是丢掉，而是**回落到拼接版**——宁可读起来散，
// 也不要读起来顺但内容是编的。
const CONF_THRESHOLD = Number(process.env.RINZE_DAILY_CONF || -1.2)

// 取最不自信的 k 个 token 的平均 logprob。
// 为什么不用平均：编造时是几个关键实体特别虚，
// 会被一堆高频虚词的平均冲淡（实测 mean 的 AUC 0.86，worst-5 是 0.92）。
function worstLogprob(logprobs, k = 5) {
  const vals = (logprobs || [])
    .map((x) => x.logprob)
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b)
  if (!vals.length) return null
  const take = vals.slice(0, Math.min(k, vals.length))
  return take.reduce((a, b) => a + b, 0) / take.length
}

/**
 * 给某一天写摘要。llm 从外面传进来（memory.js 不依赖 llm，避免循环引用）。
 * 不传 llm 就只做拼接版，行为和原来一样。
 */
async function writeDailyInner(day, llm) {
  const db = open()
  const rows = db.prepare('SELECT ts, summary, detail FROM episodes WHERE ts LIKE ? ORDER BY ts').all(day + '%')
  if (!rows.length) return { ok: false, reason: '那天没有记录' }

  // 拼接版：零推理，永远当退路
  const raw = rows
    .map((r) => String(r.summary || '').trim())
    .filter(Boolean)
    .join(' · ')
    .slice(0, 1200)

  if (!llm) {
    db.prepare(
      `INSERT INTO daily(day, summary, turns, raw) VALUES (?, ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET raw = excluded.raw`,
    ).run(day, raw.slice(0, 600), rows.length, raw)
    return { ok: true, text: raw, conf: null, generated: false }
  }

  let out
  try {
    out = await llm.chatLogprobs({
      messages: [
        { role: 'system', content: DAILY_SYS },
        { role: 'user', content: `原始记录：\n${raw}\n\n请概括这一天。` },
      ],
      temperature: 0.3,
      maxTokens: 160,
    })
  } catch (e) {
    // 生成失败退回拼接版，不要让整理流程挂掉
    db.prepare(
      `INSERT INTO daily(day, summary, turns, raw) VALUES (?, ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET raw = excluded.raw`,
    ).run(day, raw.slice(0, 600), rows.length, raw)
    return { ok: true, text: raw, conf: null, generated: false, reason: String(e.message || e).slice(0, 40) }
  }

  const text = String(out.content || '').trim()
  const conf = worstLogprob(out.logprobs)
  const trustworthy = conf != null && conf >= CONF_THRESHOLD

  if (trustworthy) {
    db.prepare(
      `INSERT INTO daily(day, summary, turns, raw, generated, confidence) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET summary = excluded.summary, raw = excluded.raw,
         generated = excluded.generated, confidence = excluded.confidence, turns = excluded.turns`,
    ).run(day, text.slice(0, 600), rows.length, raw, text, conf)
  } else {
    // 低置信：summary 保留拼接版，生成版只存在 generated 里供对照
    db.prepare(
      `INSERT INTO daily(day, summary, turns, raw, generated, confidence) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET raw = excluded.raw, generated = excluded.generated,
         confidence = excluded.confidence, turns = excluded.turns`,
    ).run(day, raw.slice(0, 600), rows.length, raw, text, conf)
  }
  return {
    ok: true,
    text: trustworthy ? text : raw,
    generated: trustworthy,
    rejected: !trustworthy,
    draft: text,
    conf,
  }
}

function readDaily(day) {
  return open().prepare('SELECT * FROM daily WHERE day = ?').get(day) || null
}

// ---------------- Markdown 导出（2026-11-01） ----------------
//
// 为什么要有：用户从第一天起就有一条硬约束——「记忆必须有本地备份」。
// SQLite 是二进制、不可 grep、不能直接带走，等于没有可读备份。
//
// 做法不改存储（SQLite 仍然是机器用的那份，FTS 检索靠它），
// 只是每次算完摘要顺手写一份人能读的 Markdown：
//
//   memory/2026-11-01.md   那一天的摘要 + 逐条
//   memory/facts.md        关于他的已知事实（当前快照）
//   memory/README.md       这个目录是什么、怎么用
//
// 导出失败绝不影响主流程——备份是附加价值，不能因为它坏了让她记不住事。
// 隔离路径覆盖时，Markdown 也必须随库/共享目录走；默认生产路径不变。
const MEM_EXPORT = path.join(
  process.env.RINZE_SHARED ? SHARED : process.env.RINZE_DB ? path.dirname(DB_FILE) : ROOT,
  'memory',
)

function safeMkdir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (_) {}
}

function exportDay(day) {
  const d = String(day || '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { ok: false, reason: 'day 格式不对' }
  const row = readDaily(d)
  const rows = open()
    .prepare('SELECT ts, who, kind, summary, detail FROM episodes WHERE ts LIKE ? ORDER BY ts')
    .all(d + '%')
  if (!row && !rows.length) return { ok: false, reason: '那天没有记录' }

  const lines = []
  lines.push('# ' + d)
  lines.push('')
  if (row && row.summary) {
    lines.push('## 摘要')
    lines.push('')
    lines.push(String(row.summary))
    lines.push('')
  }
  if (row && row.generated && row.confidence != null) {
    lines.push('> 这一天的摘要由模型生成，置信度 ' + Number(row.confidence).toFixed(3))
    lines.push('')
  }
  if (row && row.raw && row.raw !== row.summary) {
    lines.push('<details><summary>原始拼接版（零推理，作为事实兜底）</summary>')
    lines.push('')
    lines.push(String(row.raw))
    lines.push('')
    lines.push('</details>')
    lines.push('')
  }
  if (rows.length) {
    lines.push('## 逐条（' + rows.length + ' 条）')
    lines.push('')
    for (const r of rows) {
      const t = String(r.ts || '').slice(11, 16)
      const who = r.who === 'user' ? '他' : r.who || ''
      const text = String(r.detail || r.summary || '').replace(/\s+/g, ' ').trim()
      lines.push('- `' + t + '` ' + (who ? who + '：' : '') + text.slice(0, 400))
    }
    lines.push('')
  }
  lines.push('---')
  lines.push('')
  lines.push('由 `memory.js` 自动导出。**事实来源是 `data/rinze.db`，这里是它的可读快照。**')

  safeMkdir(MEM_EXPORT)
  fs.writeFileSync(path.join(MEM_EXPORT, d + '.md'), lines.join('\n') + '\n', 'utf8')
  return { ok: true, file: path.join(MEM_EXPORT, d + '.md'), episodes: rows.length }
}

function exportFacts() {
  const f = facts(50)
  const lines = ['# 关于他', '', '目前记下的事实。这些只许复述，不许补充——', '被问到上面没写的事，说记不清。', '']
  if (!f.length) {
    lines.push('（还没有记下任何事实）')
  } else {
    for (const x of f) lines.push('- **' + x.key + '**：' + x.value)
  }
  lines.push('')
  lines.push('---')
  lines.push('')
  lines.push('由 `memory.js` 自动导出，从 `data/rinze.db` 的 `facts` 表读。')
  safeMkdir(MEM_EXPORT)
  const file = path.join(MEM_EXPORT, 'facts.md')
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8')
  return { ok: true, file, count: f.length }
}

function exportReadme() {
  safeMkdir(MEM_EXPORT)
  const lines = [
    '# 记忆的可读备份',
    '',
    '这个目录是 `data/rinze.db` 的**人类可读快照**，不是事实来源。',
    '',
    '| | 用途 |',
    '|---|---|',
    '| `data/rinze.db` | 机器用的那一份（SQLite + FTS5 全文索引），她的检索靠它 |',
    '| `memory/*.md` | 人看、能 grep、能 git 管、能直接带走 |',
    '',
    '## 文件',
    '',
    '- `YYYY-MM-DD.md` —— 那一天的摘要和逐条记录',
    '- `facts.md` —— 关于他的已知事实（当前快照）',
    '',
    '## 谁写的',
    '',
    '`memory.js` 在每次算完每日摘要（`writeDaily`）和整理（`consolidate`）之后顺手写。',
    '导出失败不影响主流程——备份是附加价值，不能因为它坏了让她记不住事。',
    '',
    '## 想恢复',
    '',
    '把 `data/rinze.db` 和这个目录一起拷走就是完整备份。',
    '只拷这个目录，你得到的是可读的历史，但检索索引没了。',
    '',
  ]
  const file = path.join(MEM_EXPORT, 'README.md')
  fs.writeFileSync(file, lines.join('\n'), 'utf8')
  return { ok: true, file }
}

// 对外就用这个：算完摘要顺手导出，出错不影响返回值
async function writeDaily(day, llm) {
  const r = await writeDailyInner(day, llm)
  if (r && r.ok) {
    try {
      exportDay(day)
      exportFacts()
      exportReadme()
    } catch (e) {
      console.log('[memory] Markdown 导出失败（不影响记忆）：' + String(e.message || e).slice(0, 60))
    }
  }
  return r
}


function buildContext(userText, { maxChars = 700, extraKeywords = [], preferIds = [], recallText = '' } = {}) {
  // MemGPT 的做法：快满的时候先整理，再拼上下文。
  // 放在这里而不是让 brain 自己判断——4B 不可靠，它会一直说“还够”。
  // 只在 hard 级别才动，warn 只是提示，不值得每次都压缩。
  try {
    if (pressure().level === 'hard') {
      const r = consolidate({ beforeDays: 2 })
      if (r.freed > 0) console.log('[memory] 压力触发整理：压了 ' + r.days + ' 天 / ' + r.episodes + ' 条，释放 ' + r.freed + ' 字符')
    }
  } catch (_) {}
  const parts = []
  try {
    const f = facts(12)
    if (f.length) {
      const line = f.map((x) => `${x.key}：${x.value}`).join('；')
      // 记忆污染防护（2026-10-29）：
      // 实测她把「工作=写代码」扩写成「您常在键盘前坐到深夜」——
      // 后半句 facts 里没有，是顺着补的。单看很自然，
      // 但攒多了就变成一段假的相处史，而且她自己会当真。
      // 所以明确划线：这一块只许复述，不许补充。
      parts.push(
        '【关于他（只许复述，不许补充这里没有的细节）】' +
          line +
          '\n（被问到上面没写的事，就说记不清，不要给它编场景、编习惯、编他常说的话。）',
      )
    }
  } catch (_) {}

  try {
    // 检索分三层，按可靠性递减：
    //   ① 词面命中（BM25）——最准，但要求词面重合
    //   ② 重排选中的（preferIds）——模型看过原文后挑的，能跨过词面差异
    //   ③ 最近几条兜底——保证她至少知道刚才聊过什么
    const hits = searchWithExtra(userText, extraKeywords, { limit: 6 })
    const seen = new Set(hits.map((e) => e.id))
    // 重排结果优先级高于兜底：模型明确说"这条相关"就该带上
    if (Array.isArray(preferIds) && preferIds.length) {
      for (const id of preferIds) {
        const n = Number(id)
        if (!Number.isInteger(n) || seen.has(n)) continue
        try {
          const row = open().prepare('SELECT * FROM episodes WHERE id = ?').get(n)
          if (row) {
            seen.add(n)
            hits.push(row)
          }
        } catch (_) {}
      }
    }
    // 什么都没命中就退回到最近的几条，让她至少知道刚才聊过什么
    if (!hits.length) {
      for (const e of recent(3)) {
        if (seen.has(e.id)) continue
        seen.add(e.id)
        hits.push(e)
      }
    }
    // 只保留最相关的 4 条，按来源可信度排
    hits.sort((a, b) => (b.importance || 1) * trustOf(b.source) - (a.importance || 1) * trustOf(a.source))
    if (hits.length) {
      // 如果有「用自己的话回忆」的结果，就用它代替原文列表——
      // 这是「用幻觉做记忆」的落地：她想起的是重建过的版本，不是逐条读原文。
      // 判为 raw（漂移了）时 recallText 就是原文拼接，等价于老行为。
      if (recallText) {
        parts.push('【想起的事（我的回忆）】\n' + String(recallText).slice(0, maxChars))
      } else {
        const lines = hits.slice(0, 4).map((e) => {
          const d = e.ts.slice(0, 10)
          const tag = e.source && e.source !== 'user_said' ? `（${e.source}，未核实）` : ''
          return `${d} ${e.summary}${tag}`
        })
        parts.push('【想起的事】\n' + lines.join('\n'))
      }
    }
  } catch (_) {}

  try {
    const b = bond()
    if (b && b.turns > 0) {
      const days = b.first_met ? Math.max(1, Math.round((Date.now() - new Date(b.first_met).getTime()) / 86400000)) : 1
      parts.push(`【相处】第 ${days} 天，聊过 ${b.turns} 轮`)
    }
  } catch (_) {}

  let out = parts.join('\n\n')
  if (out.length > maxChars) out = out.slice(0, maxChars) + '…'
  return out
}

function stats() {
  const db = open()
  return {
    episodes: db.prepare('SELECT COUNT(*) c FROM episodes').get().c,
    facts: db.prepare('SELECT COUNT(*) c FROM facts').get().c,
    days: db.prepare('SELECT COUNT(*) c FROM daily').get().c,
    bond: bond(),
    file: DB_FILE,
  }
}

module.exports = {
  rerank,
  reconstructMemory, newConcreteWords,
  expandQuery, needsExpansion, searchWithExtra,
  writeDaily, readDaily, worstLogprob,
  exportDay, exportFacts, exportReadme,
  pressure, consolidate,
  open,
  keywords,
  remember,
  setFact,
  update,
  forget,
  forgetMatching,
  forgetFact,
  touchBond,
  bumpDaily,
  search,
  recent,
  between,
  facts,
  bond,
  buildContext,
  stats,
  indexForm,
  queryForm,
  DB_FILE,
  SOURCE_TRUST,
}
