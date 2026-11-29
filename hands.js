'use strict'

// 真的手：移动鼠标、点击、打字、按键。
//
// 三道保险：
//   1. shared/hands.stop 存在时，任何动作都不执行
//   2. shared/hands.dryrun 存在时，只记录不执行
//   3. 每一下都写 shared/hands.log
//
// 坐标：调用方给 0-1000 的归一化坐标，这里换算成屏幕像素。

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = __dirname
const SHARED = path.join(ROOT, 'shared')
const STOP = path.join(SHARED, 'hands.stop')
const DRY = path.join(SHARED, 'hands.dryrun')
const LOG = path.join(SHARED, 'hands.log')
const PS1 = path.join(ROOT, 'hands.ps1')

let screen = { w: 1920, h: 1080 }
let measured = false

function log(line) {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.appendFileSync(LOG, `${new Date().toISOString()}\t${line}\n`, 'utf8')
  } catch (_) {}
}

// 读一次屏幕物理尺寸（缓存）。
// 必须走 screen.ps1：那个脚本先声明 DPI 感知，否则在 200% 缩放下
// 读到的是 1920x1080 的虚拟尺寸，坐标会整体偏一半。
function measureScreen() {
  return new Promise((resolve) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'screen.ps1')], {
      windowsHide: true,
    })
    let out = ''
    ps.stdout.on('data', (d) => (out += d.toString()))
    ps.on('close', () => {
      const m = /(\d+)x(\d+)/.exec(out.trim())
      if (m) screen = { w: Number(m[1]), h: Number(m[2]) }
      measured = true
      resolve(screen)
    })
    ps.on('error', () => resolve(screen))
  })
}

function run(action, params) {
  return new Promise((resolve) => {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1, '-Action', action]
    if (params.x !== undefined) args.push('-X', String(params.x))
    if (params.y !== undefined) args.push('-Y', String(params.y))
    if (params.text !== undefined) args.push('-Text', String(params.text))
    if (params.amount !== undefined) args.push('-Amount', String(params.amount))

    const ps = spawn('powershell.exe', args, { windowsHide: true })
    let out = ''
    let err = ''
    ps.stdout.on('data', (d) => (out += d.toString()))
    ps.stderr.on('data', (d) => (err += d.toString()))
    ps.on('close', (code) => resolve({ ok: code === 0, out: out.trim(), err: err.trim() }))
    ps.on('error', (e) => resolve({ ok: false, out: '', err: String(e.message || e) }))
  })
}

/**
 * 执行一个动作。
 * action: move | click | doubleclick | type | key | scroll
 * nx, ny: 0-1000 归一化坐标（move/click/doubleclick 用）
 * text:   type/key 用
 */
async function act(action, { nx, ny, text, amount } = {}) {
  if (fs.existsSync(STOP)) {
    log(`${action} BLOCKED (hands.stop)`)
    return { ok: false, reason: '急停开关开着（shared/hands.stop），所有手部动作被拒绝' }
  }

  // 第一次动手前必须先量屏幕：默认值是 1920x1080，在 200% 缩放的机器上
  // 会让每一次点击都偏到一半的位置。
  if (!measured) await measureScreen()

  const params = {}
  let where = ''

  if (nx !== undefined && ny !== undefined) {
    params.x = Math.round((Number(nx) / 1000) * screen.w)
    params.y = Math.round((Number(ny) / 1000) * screen.h)
    where = ` px(${params.x},${params.y})`
  }
  if (text !== undefined) params.text = text
  if (amount !== undefined) params.amount = amount

  if (fs.existsSync(DRY)) {
    log(`${action} DRYRUN ${JSON.stringify({ ...params, text: params.text ? String(params.text).slice(0, 40) : undefined })}`)
    return { ok: true, dryRun: true, reason: `干跑模式：本来要${action} ${where}${text ? ' ' + String(text).slice(0, 40) : ''}` }
  }

  const r = await run(action, params)
  log(`${action} ${where}${text ? ' text=' + String(text).slice(0, 40) : ''} -> ${r.ok ? 'OK' : 'ERR'} ${r.out}`)
  return { ok: r.ok, out: r.out, err: r.err }
}

module.exports = { act, measureScreen, screen, STOP, DRY }
