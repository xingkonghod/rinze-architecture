'use strict'

const grid = document.getElementById('grid')
const cloudUrl = document.getElementById('cloud-url')
document.getElementById('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(cloudUrl.textContent)
    document.getElementById('copy').textContent = '已复制'
    setTimeout(() => { document.getElementById('copy').textContent = '复制' }, 1200)
  } catch (_) {}
})

function card(s) {
  const el = document.createElement('section')
  el.className = 'card ' + (s.running ? 'on' : 'off') + (s.paused && !s.running ? ' paused' : '')
  const dot = s.running ? (s.paused ? '运行中（但标记为关闭）' : '运行中') : (s.paused ? '已关闭（有暂停标记）' : '未运行')
  el.innerHTML = `
    <div class="head"><h2>${s.label}</h2><span class="dot"></span></div>
    <p class="desc">${s.desc}</p>
    <p class="meta">${dot}${s.port ? ' · 端口 ' + s.port : ''}</p>
    <button class="${s.running ? 'stop' : 'start'}">${s.running ? '关闭' : '开启'}</button>`
  el.querySelector('button').addEventListener('click', async (ev) => {
    const btn = ev.currentTarget
    btn.disabled = true
    btn.textContent = '处理中…'
    try {
      const r = await fetch('/api/toggle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: s.id, on: !s.running }),
      })
      const data = await r.json()
      render(data.status)
      if (data.message) flash(data.message)
    } catch (e) {
      flash('操作失败：' + e.message)
      btn.disabled = false
    }
  })
  return el
}

function flash(msg) {
  const el = document.getElementById('flash') || (() => {
    const p = document.createElement('p')
    p.id = 'flash'
    document.querySelector('header').appendChild(p)
    return p
  })()
  el.textContent = msg
  clearTimeout(flash.timer)
  flash.timer = setTimeout(() => { el.textContent = '' }, 3000)
}

function render(status) {
  if (!status || !status.services) return
  if (status.cloudUrl) cloudUrl.textContent = status.cloudUrl
  grid.innerHTML = ''
  for (const s of status.services) grid.appendChild(card(s))
}

async function refresh() {
  try {
    const r = await fetch('/api/status', { cache: 'no-store' })
    render(await r.json())
  } catch (e) {
    grid.innerHTML = '<p class="loading">控制台服务没响应，检查 panel.js</p>'
  }
}

refresh()
setInterval(refresh, 2500)
