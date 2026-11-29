'use strict'
// 真浏览器：不用内置 Electron 浏览器（那会弹一个自己的窗口抢焦点），
// 而是聚焦你正在用的 Edge / Chrome，Ctrl+L，输网址，回车——跟人一样。

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { ROOT, wait } = require('../lib')
const hands = require('../hands')

// ---------------- 真浏览器 ----------------
// 不用内置的 Electron 浏览器（那会弹一个自己的窗口抢焦点），
// 而是聚焦你正在用的 Edge / Chrome，Ctrl+L，输网址，回车——跟人一样。

const BROWSER_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'browser_open',
      description:
        '打开网站。常用站（表里有的）直接开不打字；没见过的在地址栏一个字一个字敲进去。' +
        '常用站传 site，不确定就传完整 url。',
      parameters: {
        type: 'object',
        properties: {
          site: { type: 'string', description: '网站名字，例如「哔哩哔哩」「知乎」' },
          url: { type: 'string', description: '完整网址，例如 https://example.com' },
        },
      },
    },
  },
]

const SITES_FILE = path.join(ROOT, 'sites.json')

// 每次现读，改了 sites.json 立刻生效，不用重启
function loadSites() {
  try {
    const raw = JSON.parse(fs.readFileSync(SITES_FILE, 'utf8'))
    const out = {}
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith('_')) continue
      out[String(k).toLowerCase()] = String(v)
    }
    return out
  } catch (_) {
    return {}
  }
}

function lookupSite(name) {
  const sites = loadSites()
  const key = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
  if (!key) return null
  if (sites[key]) return sites[key]

  // 输入本身就是网址时，按域名比对表里的值："x.com" 应该命中表里的 https://x.com
  const bare = (s) =>
    String(s)
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/\/.*$/, '')
      .toLowerCase()
  if (/^[\w-]+(\.[\w-]+)+/.test(key)) {
    const host = bare(key)
    for (const v of Object.values(sites)) {
      if (bare(v) === host) return v
    }
  }

  // 模糊匹配只认两个字以上的名字，否则 "x" 会匹配到 "example.com" 里的那个 x
  for (const [k, v] of Object.entries(sites)) {
    if (k.length < 2 || key.length < 2) continue
    if (k.includes(key) || key.includes(k)) return v
  }
  return null
}

function openDirect(url) {
  try {
    const p = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true })
    p.unref()
    return true
  } catch (_) {
    return false
  }
}

async function runBrowser(args) {
  const asked = String(args?.site || args?.url || '').trim()
  if (!asked) return '要打开哪个网站？'

  // ① 常用站点：直接调浏览器打开，一个字都不打
  const known = lookupSite(asked)
  if (known) {
    if (!openDirect(known)) return `打开 ${known} 失败了。`
    await wait(600)
    return `直接打开了「${asked}」（常用站点，没有打字）：${known}`
  }

  // ② 没见过的：像人一样，聚焦浏览器 → 新标签 → 一个字一个字敲 → 回车
  let target = asked
  if (!/^https?:\/\//i.test(target)) {
    target = /^[\w-]+(\.[\w-]+)+/.test(target) ? 'https://' + target : 'https://www.' + target + '.com'
  }

  let focused = await hands.act('focus', { text: 'proc:msedge' })
  if (!focused.ok) focused = await hands.act('focus', { text: 'proc:chrome' })
  if (!focused.ok) {
    focused = await hands.act('focus', { text: 'proc:browser' })
    if (!focused.ok) return '没找到打开的浏览器。请先手动打开 Edge 或 Chrome，我再去地址栏输入。'
  }
  await wait(350)

  const nt = await hands.act('key', { text: 'ctrl+t' })
  if (!nt.ok) return '开新标签失败：' + (nt.reason || nt.err)
  await wait(450)

  // 慢慢敲，像人一样
  const typed = await hands.act('typekeys', { text: target, amount: 60 })
  if (!typed.ok) return '输入网址失败：' + (typed.reason || typed.err)
  await wait(250)

  const enter = await hands.act('key', { text: 'enter' })
  if (!enter.ok) return '回车失败：' + (enter.reason || enter.err)
  return `表里没有「${asked}」，我在地址栏一个字一个字敲了 ${target} 并回车。`
}

module.exports = { BROWSER_TOOLS, runBrowser }
