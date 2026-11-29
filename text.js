'use strict'
// 纯文本处理：sanitize / normalize / 提取最后一条用户消息 / 判断有没有图。
// 无依赖、无副作用，直接从 brain.js 搬出来，方便单测。

function sanitizeReply(text) {
  // 记忆上下文里的来源标注（xxx_said，未核实）会被小模型照抄进回复。
  // 2026-10-28 实测她回「……您看需要我（rinze_said，未核实）」。
  text = String(text).replace(/[（(][a-z_]+_said[，,]\s*未核实[)）]/g, '')

  let t = String(text || '')

  // 伪工具标签：先整段删掉 <set_mood>30</set_mood>，再清理落单的开闭标签
  t = t.replace(/<(set_mood|set_hair|mood|emotion)[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
  t = t.replace(/<\/?(set_mood|set_hair|mood|emotion)[^>]*\/?>/gi, '')

  // 云端没有工具，但模型会凭空写 <run_command>ls</run_command> 这种东西
  t = t.replace(/<(run_command|tool_call|tool|function_call|invoke|shell|bash|cmd|execute)[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
  t = t.replace(/<\/?(run_command|tool_call|tool|function_call|invoke|shell|bash|cmd|execute)[^>]*\/?>/gi, '')

  // DeepSeek 会吐自己的工具调用标记 <｜｜DSML｜｜ invoke name="bash">，
  // 后面跟的是一串命令行。这些全部截掉，只留标记之前的正常说话部分。
  const dsml = t.search(/<｜[^>]*>|<｜｜DSML/)
  if (dsml >= 0) t = t.slice(0, dsml)
  t = t.replace(/<｜[^>]*>/g, '')

  // 只有括号说明、而且提到情绪/心情的整行
  t = t
    .split('\n')
    .filter((line) => {
      const s = line.trim()
      if (!s) return true
      const wrapped = /^[（(].*[）)]$/.test(s)
      return !(wrapped && /情绪|心情|设定|设为|状态/.test(s))
    })
    .join('\n')

  // 落款
  t = t.replace(/\n*\s*[—\-–]{1,3}\s*凛世\s*$/g, '')

  return t.replace(/\n{3,}/g, '\n\n').trim()
}

// AIRI 会把它的运行时提示词塞在用户消息后面，长这样：
//   [2026-10-26 12:23] 凛世，帮我在浏览器里输入哔哩哔哩
//   [Context]
//   - system:airi-runtime-prompt: 流式控制 token 必须严格使用 ...
// 不剥掉的话有两个后果：消息超 180 字被路由到云端（云端没有工具，她就动不了手），
// 而且模型会看到一堆不该看的指令。
function cleanUserText(s) {
  let t = String(s || '')
  const cut = t.indexOf('[Context]')
  if (cut >= 0) t = t.slice(0, cut)
  t = t.replace(/^\[\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}\]\s*/, '')
  // AIRI 的流式控制 token，<|NAME payload|> 这种，正文里不该出现
  t = t.replace(/<\|[^|]*\|>/g, '')
  return t.trim()
}

// AIRI 按 OpenAI 的多模态格式把消息发成 content: [{type:'text',text:'...'}]，
// 而 Ollama 的 /api/chat 只接受字符串 content，遇到数组直接 400。
// 所以进 Ollama 之前统一拍平成字符串；图另放到 messages[].images。
function normalizeMessage(m) {
  if (!m || typeof m.content === 'string' || m.content == null) return m
  if (!Array.isArray(m.content)) return { ...m, content: String(m.content) }

  const texts = []
  const images = []
  for (const p of m.content) {
    if (!p) continue
    if (typeof p === 'string') {
      texts.push(p)
      continue
    }
    if (typeof p.text === 'string') texts.push(p.text)
    const url = p.image_url && (p.image_url.url || p.image_url)
    const img = url || p.image
    if (typeof img === 'string') {
      // data:image/png;base64,xxxx -> xxxx
      images.push(img.replace(/^data:[^;]+;base64,/, ''))
    }
  }

  const out = { ...m, content: texts.join('\n').trim() }
  if (images.length) out.images = images
  return out
}

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m || m.role !== 'user') continue
    if (typeof m.content === 'string') return m.content
    if (Array.isArray(m.content)) {
      return m.content
        .filter((p) => p && p.type === 'text')
        .map((p) => p.text || '')
        .join(' ')
    }
  }
  return ''
}

function hasImage(messages) {
  for (const m of messages) {
    if (Array.isArray(m?.content) && m.content.some((p) => p && (p.type === 'image_url' || p.type === 'image'))) return true
  }
  return false
}

// “这次是任务，不是闲聊”：总结、写文书、列清单、按字数输出等
const TASK_HINTS =
  /(总结|概括|摘要|大意|写一份|写个|写一篇|整理|归纳|翻译|润色|改写|列个|列表|大纲|提纲|分析|对比|报告|申请书|邮件|说明|详细介绍|展开说说|多少字|字数|第一段|第二段|分点|格式|一句话|告诉我|是什么|讲了什么)/

// 只有像「要我动手」的话才需要工具。
// 理由：23 个工具的定义占 3299 token，占掉上下文一半多，
// 4B 模型在有工具时会把注意力放在「要不要调工具」上，
// 反而忽略提示词里的记忆——实测问「我是做什么的」，
// 带工具时答不出「写代码」，不带工具时答对。
// 这个判断只决定「给不给工具」，不影响人设和记忆注入。
// 单字（点/按/写/读）太容易误判——「说点什么」会撞上「点」。
// 所以只收两字以上的动作词。
const ACTION_HINTS = [
  '打开', '关闭', '搜一下', '搜索', '查一下', '帮我查', '找一下', '找文件',
  '读一下', '读读', '写入', '删掉', '删除', '运行', '执行',
  '点一下', '点击', '按一下', '按键', '输入', '截图', '看屏幕',
  '天气', '日程', '提醒', '记下', '记住', '记一下', '别忘了', '忘掉', '忘记',
  '聊了什么', '上次说', '帮我', '帮忙', '便条', '剪贴板',
]
function needsTools(text) {
  const t = String(text || '')
  if (!t.trim()) return false
  if (isTask(t)) return true
  return ACTION_HINTS.some((k) => t.includes(k))
}

function isTask(text) {
  return TASK_HINTS.test(String(text || ''))
}

module.exports = {
  needsTools, sanitizeReply, cleanUserText, normalizeMessage, lastUserText, hasImage, isTask }
