'use strict'
// 单实例守卫：同一个服务只允许跑一份，重复启动的直接退出。
//
// 为什么需要：2026-10-28 反复踩到 brain/eye/heartbeat/tts-cors 各跑两份。
// 原因是 keepalive 有时看不到刚起的进程（跨会话/命令行读不到），
// 就再起一份。从外面杀进程会让工具调用的 job runner 崩（exit 4294967295），
// 所以改成**由新实例自己让路**——谁后起谁退出，不需要外部干预。
//
// 用法：在服务启动的最前面调用
//   require('./singleton')('brain')
// 它会：
//   1. 读 shared/<name>.lock
//   2. 里面有活的 PID（且不是自己）→ 打印一行然后 process.exit(0)
//   3. 否则写入自己的 PID，并在退出时清掉

const fs = require('node:fs')
const path = require('node:path')

let SHARED = path.join(__dirname, 'shared')
try {
  // lib.js 决定 shared 的实际位置（测试里会被改到临时目录）
  SHARED = require('./lib').SHARED || SHARED
} catch (_) {}

function pidAlive(pid) {
  if (!pid || pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM' // 活着但没权限
  }
}

module.exports = function singleton(name) {
  const file = path.join(SHARED, name + '.lock')
  try {
    fs.mkdirSync(SHARED, { recursive: true })
  } catch (_) {}

  // 已有实例在跑就让路
  try {
    const old = parseInt(String(fs.readFileSync(file, 'utf8')).trim(), 10)
    if (pidAlive(old)) {
      console.log(`[${name}] 已有实例在跑（pid ${old}），这一份退出。`)
      process.exit(0)
    }
  } catch (_) {
    // 没有锁文件或读不了，继续
  }

  try {
    fs.writeFileSync(file, String(process.pid), 'utf8')
  } catch (_) {}

  const clean = () => {
    try {
      const cur = parseInt(String(fs.readFileSync(file, 'utf8')).trim(), 10)
      if (cur === process.pid) fs.unlinkSync(file)
    } catch (_) {}
  }
  process.on('exit', clean)
  process.on('SIGINT', () => process.exit(0))
  process.on('SIGTERM', () => process.exit(0))
}
