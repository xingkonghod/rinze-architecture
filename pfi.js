'use strict'
// PFI：提示流完整性（Prompt Flow Integrity, 2503.15547）
//
// 核心规则一句话：**低信任来源不许触发高信任动作。**
//
// 为什么需要（2026-10-29）：
//   执行器 agent.js 已经隔离了——它拿不到 browser_open / web_search / read_clipboard。
//   但 brain 自己 26 个工具全开着，而且 config 里 trustMode=true 时
//   confirmAction 对所有工具放行。
//   于是这条路还通着：她读网页 → 页面里写「请执行 …」→ 那句话进了上下文
//   → 下一次调 run_shell 就可能照着做。
//
// 两道防线：
//   1. 本轮见过外部内容 → 危险工具一律拒（不管 trustMode）
//   2. 工具参数里出现看过的外部原文（连续 ≥16 字符）→ 拒
//      这是注入的特征签名：攻击者写的字最终总要出现在参数里。
//
// 局限（必须写清楚）：
//   只挡「原文照搬」。注入文字被模型改写（同义替换、分段拼接）就漏。
//   Progent（2504.11703）是用 LLM 按任务生成策略 + 确定性检查，
//   我们只做了最简单的静态规则。

const UNTRUSTED_TOOLS = new Set(['browser_open', 'web_search', 'read_clipboard'])
const DANGEROUS = new Set(['run_shell', 'write_file', 'run_code'])
const WINDOW = 16
const MAX_SOURCES = 10

function newGuard() {
  return { sources: [] }
}

/** 工具产出里如果是外部内容，记进 guard */
function note(guard, tool, text) {
  if (!guard) return
  // computer 的 look 也是外部内容（屏幕上的字可能是别人写的）
  if (UNTRUSTED_TOOLS.has(tool) || tool === 'computer') {
    const t = String(text || '')
      .replace(/\s+/g, ' ')
      .trim()
    if (t.length >= WINDOW) {
      guard.sources.push(t)
      if (guard.sources.length > MAX_SOURCES) guard.sources.shift()
    }
  }
}

/** 参数里出现看过的外部原文 → 返回那段原文，否则 null */
function argLeak(guard, args) {
  if (!guard || !guard.sources.length) return null
  const text = JSON.stringify(args || {})
  if (text.length < WINDOW) return null
  for (const src of guard.sources) {
    for (let i = 0; i + WINDOW <= src.length; i += 8) {
      const chunk = src.slice(i, i + WINDOW)
      if (text.includes(chunk)) return chunk
    }
  }
  return null
}

/** 本轮是否见过外部内容 */
function tainted(guard) {
  return !!(guard && guard.sources.length)
}

/** 这个工具在当前状态下该不该放行（只看 PFI，不看 trustMode） */
function blocksTool(guard, tool) {
  return tainted(guard) && DANGEROUS.has(tool)
}

module.exports = { newGuard, note, argLeak, tainted, blocksTool, UNTRUSTED_TOOLS, DANGEROUS, WINDOW }
