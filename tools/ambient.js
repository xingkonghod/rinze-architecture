'use strict'
// 环境感知：天气、日程。
//
// 两个设计前提：
//   1. 默认问"我这儿"。用户没指定地点时，用 Windows 定位拿真实坐标
//      （不能用 IP 定位——开代理后会显示代理所在地）。
//   2. 日历用本地存储，不走 Outlook COM。实测 Outlook 的 COM 在无界面调用下
//      连最简查询都会卡死几分钟，会把她的回复一起阻塞。

const fs = require('node:fs')
const path = require('node:path')

const { ROOT, SHARED, readText, safeParse } = require('../lib')

const CAL_FILE = path.join(SHARED, 'calendar.json')
const GEO_PS = path.join(ROOT, 'scripts', 'location.ps1')

// WMO 天气码 → 中文
const WMO = {
  0: '晴', 1: '大体晴', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '小雨（弱）', 53: '小雨', 55: '小雨（强）',
  56: '冻雨（弱）', 57: '冻雨',
  61: '雨（弱）', 63: '雨', 65: '雨（强）',
  66: '冻雨（弱）', 67: '冻雨（强）',
  71: '雪（弱）', 73: '雪', 75: '雪（强）', 77: '雪粒',
  80: '阵雨（弱）', 81: '阵雨', 82: '阵雨（强）',
  85: '阵雪（弱）', 86: '阵雪（强）',
  95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '雷阵雨伴强冰雹',
}

const WEATHER_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'weather',
      // 故意的：这个工具没有任何参数。
      // 之前 location 是可选参数，模型会自己填一个城市（实测填了「北京」，
      // 而用户根本没提地点）。参数没了，它就没有编造的机会。
      description: '查用户所在地的天气。用户问天气必须调用。要查别的地方用 weather_at。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'weather_at',
      description: '查指定城市的天气。只在用户明确说了地名时用（"东京""老家"）；没提地名就用 weather。',
      parameters: {
        type: 'object',
        properties: {
          location: { type: 'string', description: '城市名，必填' },
          days: { type: 'number', description: '未来几天，默认 1' },
        },
        required: ['location'],
      },
    },
  },
]

const CALENDAR_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'calendar',
      description: '日程。list 看安排（默认今天），add 加一条。问安排时用 list，不要凭空说。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add'] },
          days: { type: 'number', description: 'list 时看几天，默认 1' },
          title: { type: 'string', description: 'add 时的日程内容' },
          when: { type: 'string', description: 'add 时的时间，如 2026-10-29 14:00' },
        },
        required: ['action'],
      },
    },
  },
]

// ---------------- 定位 ----------------

function locate() {
  return new Promise((resolve) => {
    const { spawn } = require('node:child_process')
    const ps = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', GEO_PS,
    ])
    let out = ''
    let done = false
    const timer = setTimeout(() => {
      if (!done) {
        done = true
        try { ps.kill() } catch (_) {}
        resolve(null)
      }
    }, 12000)
    ps.stdout.on('data', (d) => { out += d.toString() })
    ps.on('close', () => {
      if (done) return
      done = true
      clearTimeout(timer)
      const m = /^(-?\d+\.\d+),(-?\d+\.\d+)/.exec(out.trim())
      resolve(m ? { lat: Number(m[1]), lon: Number(m[2]) } : null)
    })
    ps.on('error', () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(null)
    })
  })
}

// 经纬度 → 城市名。两个源，任一成功就行（单源偶尔超时）。
async function reverseName(lat, lon) {
  try {
    const r = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh`,
      { signal: AbortSignal.timeout(6000) },
    )
    if (r.ok) {
      const j = await r.json()
      const name = [j.city, j.locality].filter(Boolean).join(' ')
      if (name) return name
    }
  } catch (_) {
    // 换下一个源
  }
  try {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&zoom=10&accept-language=zh` +
        `&lat=${lat}&lon=${lon}`,
      { headers: { 'user-agent': 'rinze-desktop/1.0' }, signal: AbortSignal.timeout(6000) },
    )
    if (r.ok) {
      const j = await r.json()
      const a = j.address || {}
      const name = a.city || a.town || a.county || a.state || j.display_name?.split(',')[0]
      if (name) return name
    }
  } catch (_) {
    // 两个都失败就给坐标
  }
  return null
}

// 地理编码对中文外国城市不可靠：搜「东京」命中的是江苏一个叫东京的小地方，
// 「大阪」直接搜不到。所以：常见外国城市先换成英文名，再按人口取最大的结果。
const CITY_ALIAS = {
  东京: 'Tokyo', 大阪: 'Osaka', 京都: 'Kyoto', 名古屋: 'Nagoya', 札幌: 'Sapporo',
  福冈: 'Fukuoka', 横滨: 'Yokohama', 神户: 'Kobe', 奈良: 'Nara', 冲绳: 'Okinawa',
  首尔: 'Seoul', 釜山: 'Busan', 新加坡: 'Singapore', 曼谷: 'Bangkok',
  纽约: 'New York', 伦敦: 'London', 巴黎: 'Paris', 柏林: 'Berlin', 罗马: 'Rome',
  洛杉矶: 'Los Angeles', 旧金山: 'San Francisco', 西雅图: 'Seattle', 芝加哥: 'Chicago',
  莫斯科: 'Moscow', 悉尼: 'Sydney', 多伦多: 'Toronto', 温哥华: 'Vancouver',
  香港: 'Hong Kong', 台北: 'Taipei', 高雄: 'Kaohsiung',
}

async function geocode(name) {
  const tries = [name]
  const alias = CITY_ALIAS[name.trim()]
  if (alias) tries.unshift(alias)

  // language=zh 和 en 的结果不一样，而且各有缺漏：
  //   「New York」用 zh 查不到纽约市（返回内布拉斯加的约克），用 en 才是 880 万人口的那个。
  // 所以两种语言都查，合起来按人口取最大。
  let best = null
  for (const q of tries) {
    for (const lang of ['en', 'zh']) {
      try {
        const r = await fetch(
          'https://geocoding-api.open-meteo.com/v1/search?count=5&language=' + lang +
            '&name=' + encodeURIComponent(q),
          { signal: AbortSignal.timeout(8000) },
        )
        if (!r.ok) continue
        const j = await r.json()
        for (const x of j.results || []) {
          if (x.latitude == null) continue
          const pop = x.population || 0
          if (!best || pop > best.pop) {
            best = {
              lat: x.latitude, lon: x.longitude,
              name: x.name, admin: x.country, pop,
            }
          }
        }
      } catch (_) {
        // 忽略，换下一个
      }
    }
    if (best && best.pop > 50000) break   // 已经找到像样的城市，别再往下试
  }
  return best
}

// ---------------- 天气 ----------------

async function runWeather(args) {
  const days = Math.min(7, Math.max(1, Number(args?.days) || 1))
  let lat
  let lon
  let place = ''

  const want = String(args?.location || '').trim()
  if (want && !/^(这里|这儿|本地|我这边|我所在|当前位置)$/.test(want)) {
    const g = await geocode(want)
    if (!g) return `找不到「${want}」这个地方。`
    lat = g.lat
    lon = g.lon
    place = [g.name, g.admin].filter(Boolean).join('，')
  } else {
    const loc = await locate()
    if (!loc) return '拿不到当前位置（系统定位没开或者被拒了）。你直接告诉我在哪个城市吧。'
    lat = loc.lat
    lon = loc.lon
    place = (await reverseName(lat, lon)) || `${lat}, ${lon}`
  }

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
    '&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max' +
    `&timezone=auto&forecast_days=${days}`
  let j
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) })
    if (!r.ok) return '天气服务暂时不可用。'
    j = await r.json()
  } catch (_) {
    return '天气服务连不上。'
  }

  const c = j.current || {}
  const lines = []
  lines.push(`${place}：${WMO[c.weather_code] || '天气不明'}，${Math.round(c.temperature_2m)}°C` +
    `（体感 ${Math.round(c.apparent_temperature)}°C，湿度 ${c.relative_humidity_2m}%，风 ${c.wind_speed_10m} km/h）`)
  const d = j.daily || {}
  if (d.time) {
    for (let i = 0; i < d.time.length; i++) {
      const tag = i === 0 ? '今天' : i === 1 ? '明天' : `${d.time[i].slice(5)}`
      const p = d.precipitation_probability_max?.[i]
      lines.push(`${tag}：${WMO[d.weather_code[i]] || '?'} ${Math.round(d.temperature_2m_min[i])}` +
        `~${Math.round(d.temperature_2m_max[i])}°C` + (p != null ? `，降水 ${p}%` : ''))
    }
  }
  return lines.join('\n')
}

// ---------------- 日历 ----------------

function loadCal() {
  const j = safeParse(readText(CAL_FILE, '{"events":[]}'))
  return Array.isArray(j.events) ? j : { events: [] }
}

function saveCal(obj) {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.writeFileSync(CAL_FILE, JSON.stringify(obj, null, 1), 'utf8')
    return true
  } catch (_) {
    return false
  }
}

async function runCalendar(args) {
  const action = String(args?.action || 'list')
  const cal = loadCal()

  if (action === 'add') {
    const title = String(args?.title || '').trim()
    if (!title) return '要加什么？没写内容。'
    const when = String(args?.when || '').trim()
    cal.events.push({ title, when, added: new Date().toISOString() })
    saveCal(cal)
    return when ? `记下了：${when} ${title}。` : `记下了：${title}。`
  }

  const days = Math.min(30, Math.max(1, Number(args?.days) || 1))
  const now = new Date()
  const end = new Date(now.getTime() + days * 86400000)
  const inRange = (cal.events || []).filter((e) => {
    if (!e.when) return true
    const t = new Date(e.when.replace(' ', 'T'))
    return Number.isNaN(t.getTime()) ? true : t >= now && t <= end
  })
  if (!inRange.length) {
    return days === 1 ? '今天没有安排。' : `接下来 ${days} 天没有安排。`
  }
  const lines = inRange.slice(0, 20).map((e) => (e.when ? `${e.when} ${e.title}` : e.title))
  return `接下来 ${days} 天的安排：\n` + lines.join('\n')
}

async function runAmbient(name, args) {
  // weather 不带地点（强制本地）；weather_at 才允许指定城市。
  // 拆成两个工具是为了从结构上堵住模型瞎填城市。
  if (name === 'weather') return runWeather({ days: args?.days })
  if (name === 'weather_at') return runWeather({ location: args?.location, days: args?.days })
  if (name === 'calendar') return runCalendar(args)
  return null
}

module.exports = {
  WEATHER_TOOLS,
  CALENDAR_TOOLS,
  AMBIENT_TOOLS: [...WEATHER_TOOLS, ...CALENDAR_TOOLS],
  runWeather,
  runCalendar,
  runAmbient,
  locate,
}
