const llm = require('./llm')
'use strict'
// 不确定性驱动的 GUI 定位（AutoFocus 的做法，适配到 Ollama）。
//
// 论文：AutoFocus: Uncertainty-Aware Active Visual Search for GUI Grounding
//       arXiv 2605.02630 · 官方代码 github.com/Mr-Bigworth/AutoFocus
//
// 和它一致的部分（不是我自己发明的）：
//   · 采样温度 τ = 0.75
//   · 每个样本从 logprobs 里算「轴向困惑度」——x、y 分开算，不合成一个数
//   · 用 3σ 置信区间框住每个样本：Bi = [xi−3σx, xi+3σx] × [yi−3σy, yi+3σy]
//   · 各向异性：σx 和 σy 不同，因为横轴和纵轴的确定性本来就不一样
//   · 按 α 放大构建候选区域，在候选里重新问
//
// 和论文不同的部分（环境限制，写在注释里，不假装一样）：
//   · 论文用 vLLM 一次拿全部 logprobs；Ollama 只能逐次请求，
//     所以 N 个样本是 N 次调用（前 N-1 次预填充有缓存，实测第二张同图 0 秒）
//   · 论文做完整的高斯溅射 + 峰值搜索；这里用「置信加权质心 + 最大 3σ 覆盖」
//     近似，效果方向一致但更简单
//
// 为什么不直接用「采样 3 次看坐标是否一致」：
//   那个只能得到离散的分散程度，拿不到 x/y 各自的确定性，
//   而论文的图 2 明确说：错的预测在轴向困惑度上明显更高。

const OLLAMA = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434'
const SAMPLES = Number(process.env.RINZE_GROUND_SAMPLES || 4)
const TAU = 0.75            // 论文的采样温度
const SIGMA_SCALE = 1.0     // PPL → σ 的缩放
const ALPHA = Number(process.env.RINZE_GROUND_ALPHA || 6)  // 候选窗口 = α·σ
// 低于这个 σ 就不放大：省一轮（每次放大要重新预填充，约 9 秒）
const CONFIDENT_SIGMA = Number(process.env.RINZE_GROUND_CONFIDENT || 8)

/**
 * 一次定位请求，带 logprobs。
 * 返回 { coord: {x,y} | null, sigma: {x,y}, raw }
 */
async function askOnce(model, b64, prompt, opts = {}) {
  // 走统一层，但需要 logprobs —— 那是我们防「坐标瞎猜」的核心：
  // σ>=100 的样本正确率 0%，σ<100 的是 44%，所以拿不到 σ 就等于没法弃权。
  // 两家的 logprobs 形状不同，在 llm.chatLogprobs 里拍平成同一种。
  const res = await llm.chatLogprobs({
    messages: [{ role: 'user', content: prompt, images: [b64] }],
    model,
    temperature: opts.temperature ?? TAU,
    maxTokens: opts.numPredict || 60,
  })
  const text = String(res.content || '')
  const coord = parseCoord(text)
  const sigma = axialSigma(res.logprobs)
  return { coord, sigma, text }
}

function parseCoord(text) {
  const m = /\{\s*"x"\s*:\s*([\d.]+)\s*,\s*"y"\s*:\s*([\d.]+)\s*\}/.exec(text)
  if (!m) return null
  const x = Number(m[1])
  const y = Number(m[2])
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

/**
 * 从 logprobs 算轴向 σ。
 *
 * 做法：把「属于 x 的数字 token」和「属于 y 的数字 token」分开，
 * 各自算困惑度 PPL = exp(-mean(logprob))，再当标准差用。
 * 分开的理由是论文的核心观察：错的预测往往只在一个轴向上不确定。
 *
 * 只拿得到整体 logprobs 时（Ollama 不给位置信息），按坐标字符串里
 * 出现顺序切分：第一个数字串是 x，第二个是 y。
 */
function axialSigma(logprobs) {
  if (!Array.isArray(logprobs) || !logprobs.length) return { x: 2, y: 2 }

  // 把 token 拼成文本，同时记住每个 token 在文本里的起止位置
  let text = ''
  const spans = []
  for (const item of logprobs) {
    const tok = String(item?.token ?? '')
    spans.push({ start: text.length, end: text.length + tok.length, lp: item?.logprob })
    text += tok
  }

  // 找出文本里的数字串（坐标）
  const nums = []
  const re = /\d+/g
  let m
  while ((m = re.exec(text)) !== null) nums.push({ start: m.index, end: m.index + m[0].length })

  const collect = (n) => {
    if (!n) return null
    const vals = []
    for (const s of spans) {
      if (typeof s.lp !== 'number' || s.lp >= 0) continue
      // token 和这个数字串有重叠就算数
      if (s.end > n.start && s.start < n.end) vals.push(s.lp)
    }
    if (!vals.length) return null
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length
    return Math.exp(-mean)
  }

  const sx = collect(nums[0])
  const sy = collect(nums[1])
  // PPL 落在 1~无穷；截一下，避免个别 token 概率极低导致 σ 爆炸
  const clamp = (v) => Math.min(200, Math.max(1, (v ?? 2) * SIGMA_SCALE))
  return { x: clamp(sx), y: clamp(sy) }
}

/**
 * 多次采样 + 置信加权，得到坐标和不确定度。
 * 坐标单位是 0-1000 的归一化值；σ 也是同一个单位。
 */
// 中位数。偶数个取中间两数的平均值——
// 取小的那个会系统性偏低：实测 median([0,36]) 取了 0，
// 把「设置」的横坐标拽到了屏幕最左边。
function median(a) {
  if (!a.length) return 0
  const s = a.slice().sort((p, q) => p - q)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

// MAD → 标准差的无偏换算系数（正态假设下）
const MAD_K = 1.4826

// 找最大簇。
// 为什么需要：实测同一句「设置」四次采样是 (716,52) (490,889) (12,18) (706,55)——
// 分成两簇，2:2。中位数在这种情况下取到 (490,52)，是把两簇各取一个轴的产物，
// 毫无意义。多峰分布只能找峰值，不能求平均——这也是论文做高斯溅射找峰的原因。
//
// radius 是「算作同一簇」的距离（0-1000 尺度），默认 60 ≈ 屏幕的 6%。
function modeCluster(got, radius = 60) {
  const rest = got.slice()
  const clusters = []
  while (rest.length) {
    const seed = rest.shift()
    const c = [seed]
    for (let i = rest.length - 1; i >= 0; i--) {
      const d = Math.hypot(rest[i].coord.x - seed.coord.x, rest[i].coord.y - seed.coord.y)
      if (d <= radius) c.push(rest.splice(i, 1)[0])
    }
    clusters.push(c)
  }
  const sigmaSum = (c) => c.reduce((s, g) => s + g.sigma.x + g.sigma.y, 0)
  clusters.sort((a, b) => b.length - a.length || sigmaSum(a) - sigmaSum(b))
  return clusters[0]
}

async function sampleField(model, b64, prompt, opts = {}) {
  const n = opts.samples || SAMPLES
  const got = []
  let failed = 0
  for (let i = 0; i < n; i++) {
    try {
      const r = await askOnce(model, b64, prompt, opts)
      // (0,0) 当成「没找到」。实测模型找不到东西时常回 {"x":0,"y":0}，
      // 如果当真，会把质心拽到左上角——这就是「点偏到角落」的来源之一。
      // 坐标过分靠近左上角就当没找到：实测模型找不到东西时爱回 {x:0,y:0}，
      // 或者 0.x、0.y 这种。真在左上角的控件极罕见，误伤代价远小于被拽偏。
      if (r.coord && !(r.coord.x < 3 && r.coord.y < 3)) got.push(r)
      else failed++
    } catch (_) {
      failed++
    }
  }
  if (!got.length) return null

  // 先找最大簇，再在簇内算中位数。
  // 直接对全部样本取中位数在多峰时会得到毫无意义的点（两簇各取一个轴）。
  const cluster = modeCluster(got)
  const cx = median(cluster.map((g) => g.coord.x))
  const cy = median(cluster.map((g) => g.coord.y))

  // 离散度用 MAD：同样是抗离群的。
  // 单个样本时没有离散度可言，只能信模型自报的 σ。
  let sx
  let sy
  // 簇内只有 2 个点时 MAD 会退化（median([0,36]) 两数平均也还是 18，
  // 但 |x-cx| 的中位数可能变成 0），所以少于 3 个点就直接用最大偏差。
  if (cluster.length >= 3) {
    const madX = median(cluster.map((g) => Math.abs(g.coord.x - cx)))
    const madY = median(cluster.map((g) => Math.abs(g.coord.y - cy)))
    sx = madX * MAD_K
    sy = madY * MAD_K
  } else if (cluster.length >= 2) {
    sx = Math.max(...cluster.map((g) => Math.abs(g.coord.x - cx)))
    sy = Math.max(...cluster.map((g) => Math.abs(g.coord.y - cy)))
  } else {
    sx = 0
    sy = 0
  }

  // 有「竞争假设」时，不确定性还要算上它们有多远。
  // 实测「设置」给出 (0,325) 和 (364,318)：簇内看着很确定，
  // 但旁边 364 个单位处还有一个同样合理的答案——那就是不确定。
  // 除以 3 是因为我们用 3σ 当置信区间，落后 3σ 的对手意味着 σ ≈ 距离/3。
  const rivals = got.filter((g) => !cluster.includes(g))
  if (rivals.length) {
    const d = Math.min(...rivals.map((g) => Math.hypot(g.coord.x - cx, g.coord.y - cy)))
    const rivalSigma = d / 3
    if (rivalSigma > sx) sx = rivalSigma
    if (rivalSigma > sy) sy = rivalSigma
  }
  // 模型自报的轴向 σ 当中位数，作为下限：
  // 样本碰巧聚在一起，但模型说自己在猜，那就该信模型。
  const modelSx = median(cluster.map((g) => g.sigma.x))
  const modelSy = median(cluster.map((g) => g.sigma.y))
  sx = Math.max(sx, modelSx)
  sy = Math.max(sy, modelSy)

  // 一致性惩罚：最大簇只占少数样本时，说明模型严重分歧。
  // 实测「设置」两次采样给出 (716,52) 和 (490,889)，四簇各一个——
  // 这时候簇内 MAD 是 0（每簇只有 1 个点），σ 会假性变小，
  // 结果就是「明明在瞎猜，却当成很确定」。
  const agree = cluster.length / got.length
  if (agree < 0.6) {
    sx *= 3
    sy *= 3
  }

  return {
    coord: { x: cx, y: cy },
    sigma: { x: sx, y: sy },
    agree,
    samples: got.map((g) => ({ c: g.coord, s: g.sigma })),
    n: got.length,
    failed,
  }
}

/** 3σ 候选框（归一化 0-1000 坐标），按 α 放大，并夹在画面内 */
function regionOf(field, alpha = ALPHA) {
  const r = 3 * Math.max(field.sigma.x, field.sigma.y) * (alpha / 6)
  const half = Math.max(24, Math.min(400, r))
  const x1 = Math.max(0, Math.round(field.coord.x - half))
  const y1 = Math.max(0, Math.round(field.coord.y - half * 0.6))
  const x2 = Math.min(1000, Math.round(field.coord.x + half))
  const y2 = Math.min(1000, Math.round(field.coord.y + half * 0.6))
  return { x1, y1, x2, y2, half }
}


/**
 * 完整定位流程：采样 → 判断确定性 → 不确定就放大重问 → 映射回全图坐标。
 *
 * @param {object} o
 *   o.model   模型名
 *   o.prompt  提示词（里面带要点的文字）
 *   o.image   { b64, w, h }  当前看的图
 *   o.crop    (rect) => Promise<{ b64, w, h }>  从全图裁一块（rect 是 0-1000 归一化）
 *   o.confidentSigma  低于这个 σ 就不放大，直接返回（省时间）
 */
async function locate(o) {
  const confident = o.confidentSigma ?? CONFIDENT_SIGMA
  const first = await sampleField(o.model, o.image.b64, o.prompt, o.opts || {})
  if (!first) return null

  const spread = Math.max(first.sigma.x, first.sigma.y)
  if (!o.crop || spread <= confident) {
    return { coord: first.coord, sigma: first.sigma, zoomed: false, spread, field: first }
  }

  const region = regionOf(first)
  let zoomed
  try {
    zoomed = await o.crop(region)
  } catch (_) {
    return { coord: first.coord, sigma: first.sigma, zoomed: false, spread, field: first }
  }
  if (!zoomed) return { coord: first.coord, sigma: first.sigma, zoomed: false, spread, field: first }

  const second = await sampleField(o.model, zoomed.b64, o.prompt, o.opts || {})
  if (!second) return { coord: first.coord, sigma: first.sigma, zoomed: false, spread, field: first }

  // 放大图里的坐标是相对那块区域的，映射回全图
  const rw = region.x2 - region.x1
  const rh = region.y2 - region.y1
  const fx = region.x1 + (second.coord.x / 1000) * rw
  const fy = region.y1 + (second.coord.y / 1000) * rh
  const sx = (second.sigma.x / 1000) * rw
  const sy = (second.sigma.y / 1000) * rh

  return {
    coord: { x: fx, y: fy },
    sigma: { x: sx, y: sy },
    zoomed: true,
    spread,
    region,
    first: { coord: first.coord, sigma: first.sigma },
    field: second,
  }
}
module.exports = {
  askOnce, sampleField, regionOf, locate, parseCoord, axialSigma,
  median, modeCluster, TAU, SAMPLES, ALPHA, CONFIDENT_SIGMA,
}
