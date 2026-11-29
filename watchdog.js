'use strict'
// 看门狗：检查 keepalive 是不是还活着。
//
// 为什么需要（2026-11-01 实际发生的事）：
//   keepalive 从 10/30 00:16 起挂了 62 小时没人知道。
//   根因是 ExecutionTimeLimit=PT72H + IgnoreNew——那次运行卡住，
//   占着"实例"最长 72 小时，后续每 10 分钟的触发全被静默丢弃。
//   而所有服务都靠它拉起，所以整套系统陪着死了两天半。
//
// 这个故障的形状是「系统坏了，修它的东西也坏了」。单靠 keepalive 自己
// 永远发现不了，必须有一个**独立**的东西从外面看它。
//
// 它做三件事：
//   1. 读计划任务的 LastRunTime，超过 STALE_MIN 分钟没跑就报警
//   2. 顺手探一下关键端口，把实际状态写进记录
//   3. 报警方式：写 shared/watchdog.log + 桌面通知（尽力而为）
//
// **它不修东西。** 修复交给 keepalive，看门狗只负责让人知道。
// 一个东西既修又报警，坏了就两样都没有——这正是这次事故的教训。

const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = __dirname
const SHARED = path.join(ROOT, 'shared')
const LOG = path.join(SHARED, 'watchdog.log')
const STATE = path.join(SHARED, 'watchdog.json')

const STALE_MIN = Number(process.env.RINZE_WATCHDOG_STALE_MIN || 30)
const PORTS = [11600, 11500, 8089, 8090]

function log(line) {
  try {
    fs.mkdirSync(SHARED, { recursive: true })
    fs.appendFileSync(LOG, new Date().toISOString() + '\t' + line + '\n', 'utf8')
  } catch (_) {}
}

function taskInfo() {
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        '$i = Get-ScheduledTaskInfo -TaskName "rinze-keepalive" -ErrorAction SilentlyContinue; if ($i) { "$($i.LastRunTime.ToFileTimeUtc())|$($i.LastTaskResult)|$($i.NextRunTime.ToFileTimeUtc())" }',
      ],
      { encoding: 'utf8', timeout: 20000, windowsHide: true },
    ).trim()
    const [last, result, next] = out.split('|')
    const toDate = (ft) => {
      const n = Number(ft)
      if (!Number.isFinite(n) || n <= 0) return null
      // FILETIME → JS Date：从 1601-01-01 起的 100 纳秒数
      return new Date(n / 10000 - 11644473600000)
    }
    return { last: toDate(last), result: Number(result), next: toDate(next) }
  } catch (_) {
    return null
  }
}

function portOpen(port) {
  // 用 node 的 net 做一次快速连接，不用 Test-NetConnection（那个慢五秒）
  return new Promise((resolve) => {
    const sock = require('node:net').connect({ host: '127.0.0.1', port }, () => {
      sock.destroy()
      resolve(true)
    })
    sock.on('error', () => resolve(false))
    sock.setTimeout(700, () => {
      sock.destroy()
      resolve(false)
    })
  })
}

function notify(title, msg) {
  // 桌面通知：用 PowerShell 的气泡。失败就算了，日志里已经有一份
  try {
    const ps = [
      '-NoProfile',
      '-Command',
      "Add-Type -AssemblyName System.Windows.Forms; " +
        '$n = New-Object System.Windows.Forms.NotifyIcon; ' +
        '$n.Icon = [System.Drawing.SystemIcons]::Warning; $n.Visible = $true; ' +
        `$n.ShowBalloonTip(10000, ${JSON.stringify(title)}, ${JSON.stringify(msg)}, 'Warning'); ` +
        'Start-Sleep -Seconds 1; $n.Dispose()',
    ]
    execFileSync('powershell.exe', ps, { timeout: 15000, windowsHide: true })
  } catch (_) {}
}

async function main() {
  const info = taskInfo()
  const ports = {}
  for (const p of PORTS) ports[p] = await portOpen(p)

  const now = Date.now()
  const state = { at: new Date().toISOString(), info, ports }

  if (!info || !info.last) {
    // 读不到任务信息本身就是问题
    log('ALERT 读不到 rinze-keepalive 的任务记录')
    notify('凛世看门狗', '读不到 keepalive 的任务记录，检查一下计划任务')
    fs.writeFileSync(STATE, JSON.stringify(state, null, 1))
    return
  }

  const mins = Math.round((now - info.last.getTime()) / 60000)
  const stale = mins > STALE_MIN
  const down = Object.entries(ports)
    .filter(([, up]) => !up)
    .map(([p]) => p)

  state.ageMinutes = mins
  state.stale = stale
  state.down = down
  fs.writeFileSync(STATE, JSON.stringify(state, null, 1), 'utf8')

  if (stale) {
    log('ALERT keepalive ' + mins + ' 分钟没跑（阈值 ' + STALE_MIN + '）  端口不通: ' + (down.join(',') || '无'))
    notify('凛世看门狗', 'keepalive ' + mins + ' 分钟没运行了，服务可能已停')
    return
  }

  if (down.length) {
    // keepalive 在跑但端口不通——可能是刚重启途中，连续两次才报警
    log('WARN keepalive ' + mins + ' 分钟前跑过，但这些端口不通: ' + down.join(','))
    return
  }

  log('OK keepalive ' + mins + ' 分钟前跑过，端口全通')
}

main().catch((e) => {
  log('ERROR ' + String(e && e.message ? e.message : e))
})
