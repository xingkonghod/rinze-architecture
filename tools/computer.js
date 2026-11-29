'use strict'
// 像真人一样操作电脑：截图 → 视觉模型给 0-1000 归一化坐标 → hands 换算成像素并真的点下去。

const fs = require('node:fs')
const llm = require('../llm')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { ROOT, SHARED, wait } = require('../lib')
const hands = require('../hands')
const grounding = require('../vision-grounding')
const { load } = require('../config')

const cfg = load()
const VISION_HOST = cfg.visionHost
const VISION_MODEL = cfg.visionModel
const NUM_CTX = cfg.numCtx
const KEEP_ALIVE = cfg.keepAlive
const NUM_GPU = cfg.numGpu

// ---------------- 像真人一样操作电脑 ----------------
// 截图 → 视觉模型给 0-1000 归一化坐标 → hands 换算成像素并真的点下去。

const COMPUTER_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'computer',
      description:
        '操作电脑。click_text=按屏幕上的文字点击；type=输入；type_slow=一个字一个字敲；key=按键；look=看屏幕。' +
        '一次只做一个动作。用户说「点一下X」就只点X，不要接着输入或回车。' +
        '打字前先让光标进输入框：网址用 key ctrl+l，页面搜索框用 click_text 点它。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['click_text', 'type', 'type_slow', 'key', 'look'] },
          text: { type: 'string', description: 'click_text 时是要点的文字；type/type_slow 时是要输入的内容；key 时用英文键名，例如 space / enter / esc / tab / backspace / ctrl+a（不要传字面空格或中文）' },
        },
        required: ['action'],
      },
    },
  },
]

function shotFile() {
  return path.join(os.tmpdir(), 'rinze-look.png')
}

function cropFile() {
  return path.join(os.tmpdir(), 'rinze-crop.png')
}

function screenshotHash(file) {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex')
  } catch (_) {
    return ''
  }
}

function captureScreen(w = 1280, h = 720) {
  return new Promise((resolve, reject) => {
    const p = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'capture.ps1'), shotFile(), '-W', String(w), '-H', String(h)],
      { windowsHide: true },
    )
    let err = ''
    p.stderr.on('data', (d) => (err += d.toString()))
    p.on('error', reject)
    p.on('close', (code) =>
      code === 0 && fs.existsSync(shotFile()) ? resolve(shotFile()) : reject(new Error('截图失败 ' + err.slice(0, 120))),
    )
  })
}

// 抓屏幕上一块区域，1:1 不缩放。用来把看不清的小目标放大。
function captureRegion(x, y, w, h) {
  return new Promise((resolve, reject) => {
    const p = spawn(
      'powershell.exe',
      [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'capture.ps1'),
        cropFile(), '-X', String(Math.round(x)), '-Y', String(Math.round(y)),
        '-CW', String(Math.round(w)), '-CH', String(Math.round(h)),
      ],
      { windowsHide: true },
    )
    let err = ''
    p.stderr.on('data', (d) => (err += d.toString()))
    p.on('error', reject)
    p.on('close', (code) =>
      code === 0 && fs.existsSync(cropFile()) ? resolve(cropFile()) : reject(new Error('区域截图失败 ' + err.slice(0, 120))),
    )
  })
}

async function askVision(prompt, file) {
  const b64 = fs.readFileSync(file).toString('base64')
  // 走统一层：llama.cpp 的视觉编码在 GPU 上，比 Ollama 的 CPU 路径快一个数量级
  const out = await llm.chat({
    messages: [{ role: 'user', content: prompt, images: [b64] }],
    model: VISION_MODEL,
    temperature: 0,
    maxTokens: 200,
  })
  return String(out.content || '').trim()
}

// 模型常把 JSON 包在 ``` 里，容错解析
function parseCoord(text) {
  const m = /\{\s*"x"\s*:\s*([\d.]+)\s*,\s*"y"\s*:\s*([\d.]+)\s*\}/.exec(text)
  if (!m) return null
  const x = Number(m[1])
  const y = Number(m[2])
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

// 强制引用再行动：在提议的点击位置旁边裁一小块，单独问「这里写的是什么」。
// 和定位是两次互相独立的判断——对不上就说明至少有一次错了。
//
// 为什么不直接查 OCR / UIA：
//   OCR 要额外装东西，UIA 拿不到网页和 canvas 里的字。
//   让模型自己再认一遍是最便宜、覆盖面最广的做法。
//   代价是多一次视觉调用（1280 宽约 0.9 秒）。
//
// 比较用「包含」而不是「相等」：按钮上的字常常带图标或前后缀，
// 认出来「保存 Ctrl+S」也应该算对上了。
function normText(t) {
  // 去掉空白和常见标点，只留文字；按钮上的字常带图标或「Ctrl+S」这种后缀
  return String(t || '')
    .toLowerCase()
    .replace(/[\s·・.,，:：()（）、\-—_[\]{}<>《》/|]/g, '')
}

async function verifyTargetText(want, px, py, sw, sh) {
  const CW = Math.min(420, sw)
  const CH = Math.min(180, sh)
  const rx = Math.max(0, Math.min(sw - CW, px - Math.round(CW / 2)))
  const ry = Math.max(0, Math.min(sh - CH, py - Math.round(CH / 2)))
  let seen = ''
  try {
    const crop = await captureRegion(rx, ry, CW, CH)
    seen = await askVision(
      '这一小块区域上写着什么字？原样照抄出来，不要解释、不要加标点。' +
        '如果没有文字（只有图形或空白），只回答「无」。',
      crop,
    )
  } catch (e) {
    // 认不出来不算失败——不能因为截图出错就把正常点击也拦掉
    return { ok: true, seen: '(认不出：' + String(e.message || e).slice(0, 30) + ')' }
  }
  const w = normText(want)
  const s2 = normText(seen)
  if (!w) return { ok: true, seen }
  // 认出来是「无」或者完全对不上，才拦
  const ok = s2.includes(w) || (w.length >= 2 && w.includes(s2) && s2.length >= 2)
  return { ok, seen }
}

async function runComputer(args) {
  const action = String(args?.action || '').toLowerCase()
  const text = String(args?.text || '')

  if (action === 'look') {
    // 看内容要清楚：1080p
    const f = await captureScreen(1920, 1080)
    return await askVision('用一句话描述这张屏幕截图里有什么窗口和内容，不超过 60 字。', f)
  }

  if (action === 'type') {
    if (!text) return '要输入什么？'
    const r = await hands.act('type', { text })
    if (!r.ok) return '输入失败：' + (r.reason || r.err)
    return r.dryRun ? '（干跑模式：没有真的输入）' : '已经输入了。'
  }

  if (action === 'type_slow') {
    if (!text) return '要输入什么？'
    // 真人往有内容的框里打字前会先全选，否则就成了往后拼接
    await hands.act('key', { text: 'ctrl+a' })
    await wait(150)
    // 一个字一个字真的敲：SendInput 直投字符，不会被输入法改写成中文
    const r = await hands.act('typekeys', { text, amount: 90 })
    if (!r.ok) return '逐字输入失败：' + (r.reason || r.err)
    return r.dryRun ? '（干跑模式：没有真的输入）' : `已经一个字一个字地输入了「${text}」（输入前先全选了原内容）。`
  }

  if (action === 'key') {
    // 模型经常把键名写成字面字符或中文（" " / "空格" / "回车"），
    // 之前会直接透传给 hands.ps1 然后失败。这里先归一化。
    const r = await hands.act('key', { text: normalizeKey(text) })
    if (!r.ok) return '按键失败：' + (r.reason || r.err)
    return r.dryRun ? '（干跑模式：没有真的按键）' : `已经按下 ${normalizeKey(text)}。`
  }

  if (action === 'click_text') {
    if (!text) return '要点哪里？'

    const ask = (file) =>
      askVision(
        // 提示词里**不能出现字面角点数字**。原来写「左上角是 (0,0)，右下角是 (1000,1000)」，
        // 4B 会直接抄这两个数——实测问「第一条深灰色横条」，三次都答 500,980，
        // 一模一样、σ=1（极其自信），而真实位置在 y≈70。
        // 去掉字面数字之后变成 50,50 / 50,98 / 50,997，接近真实位置。
        //
        // 这和人格提示词里「抄示例句子」是同一类毛病：小模型把示例当答案。
        // 所以坐标说明只能用文字描述，不能举具体数值。
        `在截图里找出「${text}」，返回它中心的坐标。只输出 JSON：{"x":数字,"y":数字}。` +
          '坐标是归一化到千分比的整数：画面左上角对应最小值，右下角对应最大值。找不到就只输出 {}。',
        file,
      )

    const s = hands.screen
    if (!s || !s.w) await hands.measureScreen()
    const sw = hands.screen.w
    const sh = hands.screen.h

    // 新路线（默认开）：不确定性驱动。
    // 依据 AutoFocus（2605.02630）：坐标 token 的困惑度反映空间不确定性，
    // 不确定就放大重问，而不是「点完没反应再重试」。
    // 关掉用 RINZE_GROUND=legacy。
    const useUncertain = String(process.env.RINZE_GROUND || 'uncertain') !== 'legacy'

    if (useUncertain) {
      const shot = await captureScreen(1280, 720)
      const hashBefore = screenshotHash(shot)
      const prompt =
        `在截图里找出「${text}」，返回它中心的坐标。只输出 JSON：{"x":数字,"y":数字}。` +
        '坐标用 0-1000 的归一化值，左上角是 (0,0)，右下角是 (1000,1000)。找不到就只输出 {}。'

      let res = null
      try {
        res = await grounding.locate({
          model: VISION_MODEL,
          prompt,
          // captureScreen 返回的是临时文件名，不是 base64
          image: { b64: fs.readFileSync(shot).toString('base64') },
          crop: process.env.RINZE_GROUND_ZOOM === '1' ? async (rect) => {
            const rx = Math.round((rect.x1 / 1000) * sw)
            const ry = Math.round((rect.y1 / 1000) * sh)
            const rw = Math.max(40, Math.round(((rect.x2 - rect.x1) / 1000) * sw))
            const rh = Math.max(30, Math.round(((rect.y2 - rect.y1) / 1000) * sh))
            const c = await captureRegion(rx, ry, rw, rh)
            return { b64: fs.readFileSync(c).toString('base64') }
          } : null,
          opts: { numCtx: NUM_CTX, numGpu: NUM_GPU, keepAlive: KEEP_ALIVE },
        })
      } catch (e) {
        res = null
      }

      if (!res || !res.coord) return `屏幕上没找到「${text}」。`

      // 弃权：σ 太大时不点，改成问。
      // 依据 2026-10-28 的实测（ScreenSpot-Pro 42 条 Windows 样本）：
      //   σ ≥ 100 的 12 条全部点错（正确率 0%）
      //   σ < 100 的 27 条正确率 44%
      // 与其自信地点错，不如说一句「我不太确定」——依据 Designing for Doubt
      // （2606.02965）：弃权要和行动同等对待，不能当成失败。
      const abstainSigma = Number(process.env.RINZE_GROUND_ABSTAIN || 100)
      if (res.spread >= abstainSigma) {
        return `「${text}」我不太确定在哪——刚才几次看的位置差得比较多，` +
          `大概在画面 ${Math.round(res.coord.x / 10)}% / ${Math.round(res.coord.y / 10)}% 那一带。` +
          `要我再仔细看看，还是您指一下？`
      }

      if (fs.existsSync(path.join(SHARED, 'hands.dryrun'))) {
        const r = await hands.act('click', { nx: res.coord.x, ny: res.coord.y })
        return r.dryRun
          ? `（干跑模式：想点「${text}」，归一化 ${Math.round(res.coord.x)}, ${Math.round(res.coord.y)}，不确定度 ${res.spread.toFixed(1)}，${res.zoomed ? '放大过' : '没放大'}，但没有真的点）`
          : '干跑没有生效。'
      }

      const r = await hands.act('click', { nx: res.coord.x, ny: res.coord.y })
      if (!r.ok) return '点击失败：' + (r.reason || r.err)

      await wait(650)
      const after = await captureScreen(1280, 720)
      const changed = screenshotHash(after) !== hashBefore
      const tail = res.zoomed ? '（放大过局部）' : `（不确定度 ${res.spread.toFixed(1)}）`
      return changed
        ? `点了「${text}」${tail}，画面有变化。`
        : `点了「${text}」${tail}，但画面没变化——可能没点中，或者这个按钮本来就不改变画面。`
    }

    // 旧路线：单次定位 + 失败后放大重试。
    // 留着是因为它是「点完没反应」时的兜底，也方便和上面那条做对比。
    const before = await captureScreen(1280, 720)
    const hashBefore = screenshotHash(before)
    const c1 = parseCoord(await ask(before))
    if (!c1) return `屏幕上没找到「${text}」。`

    const px1 = Math.round((c1.x / 1000) * sw)
    const py1 = Math.round((c1.y / 1000) * sh)

    // 强制引用再行动：点之前先单独认一遍「那块地方写的是什么」。
    // 定位和点击是两次独立的判断，如果它们对不上，说明至少有一次错了——
    // 宁可不动，也不要盲点。这是唯一能拦住"自信地点到错地方"的廉价办法。
    const quote = await verifyTargetText(text, px1, py1, sw, sh)
    if (!quote.ok) {
      return `没点。「${text}」的位置上认出来的是「${quote.seen || '（看不清）'}」，对不上——可能定位错了，我不盲点。`
    }

    if (fs.existsSync(path.join(SHARED, 'hands.dryrun'))) {
      const r = await hands.act('click', { nx: c1.x, ny: c1.y })
      return r.dryRun ? `（干跑模式：想点「${text}」，归一化 ${Math.round(c1.x)}, ${Math.round(c1.y)}，但没有真的点）` : '干跑没有生效。'
    }

    let r = await hands.act('click', { nx: c1.x, ny: c1.y })
    if (!r.ok) return '点击失败：' + (r.reason || r.err)

    // 点完回看：画面有没有变化
    await wait(650)
    const after1 = await captureScreen(1280, 720)
    if (screenshotHash(after1) !== hashBefore) {
      return `点了「${text}」，画面有变化。`
    }

    // 第 2 级：画面没动，可能是点偏了。以那个点为中心 1:1 抓一块，放大后再找一次。
    const CW = Math.min(1400, sw)
    const CH = Math.min(900, sh)
    const rx = Math.max(0, Math.min(sw - CW, px1 - Math.round(CW / 2)))
    const ry = Math.max(0, Math.min(sh - CH, py1 - Math.round(CH / 2)))

    const crop = await captureRegion(rx, ry, CW, CH)
    const c2 = parseCoord(await ask(crop))
    if (!c2) return `点了「${text}」，但画面没有变化，放大后也没找到它——可能没点中。`

    const px2 = rx + Math.round((c2.x / 1000) * CW)
    const py2 = ry + Math.round((c2.y / 1000) * CH)
    r = await hands.act('click', { nx: (px2 / sw) * 1000, ny: (py2 / sh) * 1000 })
    if (!r.ok) return '第二次点击失败：' + (r.reason || r.err)

    await wait(650)
    const after2 = await captureScreen(1280, 720)
    if (screenshotHash(after2) !== hashBefore) {
      return `点了「${text}」。第一次点偏了，放大到局部重新定位后点中了。`
    }
    return `点了「${text}」两次（第二次是放大到局部重新定位的），但画面都没有变化——可能没点中，或者这个按钮点了本来就不改变画面。`
  }

  return '不认识的动作：' + action
}

// 把模型可能给出的各种写法映射成 hands.ps1 认的键名。
// 实测模型会传 " "（字面空格）、"空格"、"回车" 这类，直接透传会失败。
const KEY_ALIAS = {
  ' ': 'space', '　': 'space', 'spacebar': 'space', '空格': 'space', '空格键': 'space',
  '回车': 'enter', '换行': 'enter', 'return': 'enter',
  '退出': 'esc', 'escape': 'esc',
  '制表': 'tab', 'tab键': 'tab',
  '退格': 'backspace', '删除': 'backspace',
  '向上': 'up', '向下': 'down', '向左': 'left', '向右': 'right',
}
function normalizeKey(text) {
  const raw = String(text == null ? '' : text).trim()
  if (!raw) return 'space'
  const lower = raw.toLowerCase()
  if (KEY_ALIAS[lower]) return KEY_ALIAS[lower]
  if (KEY_ALIAS[raw]) return KEY_ALIAS[raw]
  // "ctrl+空格" 这类组合，逐段归一化
  if (raw.includes('+')) {
    return raw.split('+').map((p) => normalizeKey(p)).join('+')
  }
  return lower
}
module.exports = { COMPUTER_TOOLS, runComputer,
  verifyTargetText,
  normText,
}
