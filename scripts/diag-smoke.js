// 诊断：定位为什么返回 null，眼睛为什么不更新
const fs = require('fs')
const path = require('path')
const ROOT = '%USERPROFILE%/desktop-rinze'

;(async () => {
  const g = require(ROOT + '/vision-grounding')
  const b64 = fs.readFileSync(ROOT + '/out/bench-screen.png').toString('base64')
  const prompt = '第一条工具栏的坐标，用 {"x": 数字, "y": 数字} 回答，按 0-1000 归一化。'
  const r = await g.askOnce(undefined, b64, prompt, {})
  console.log('  askOnce coord:', JSON.stringify(r.coord))
  console.log('  askOnce sigma:', JSON.stringify(r.sigma))
  console.log('  askOnce 原文:', JSON.stringify(String(r.text || '').slice(0, 100)))

  // sampleField 是不是把结果丢了
  const f = await g.sampleField(undefined, b64, prompt, { samples: 2 })
  console.log('  sampleField:', f ? `coord=${JSON.stringify(f.coord)} sigma=${JSON.stringify(f.sigma)}` : 'null')

  // 眼睛的暂停标记
  for (const name of ['eye.pause', 'tts.pause', 'ear.pause', 'busy']) {
    const p = path.join(ROOT, 'shared', name)
    console.log(`  ${name}: ${fs.existsSync(p) ? '存在' : '不存在'}`)
  }
})()
