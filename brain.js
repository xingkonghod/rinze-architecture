'use strict'

// rinze-brain v3：装配入口。业务逻辑在 brain/index.js、tools/、persona/、upstream.js、server.js。
// 零依赖，只用 Node 内置模块。
//
//   AIRI ─┐                        ┌─> 本地 Ollama（闲聊、陪看、免费、离线）
//         ├─> :11500 路由 ─────────┤
//   AIRI  ┘                        └─> DeepSeek 云端（长问题、需要想清楚的）

const { load, readAppCloud, appCloudReady } = require('./config')

// 单实例守卫：重复启动的这份直接退出（见 singleton.js）
// cloud-brain.js 用 RINZE_SINGLETON 换一个锁名，才能和本地 brain 同时跑。
require('./singleton')(process.env.RINZE_SINGLETON || 'brain')
const { loadLastSeen } = require('./persona/time')
const { createServer } = require('./server')

const cfg = load()

loadLastSeen()

createServer().listen(cfg.port, '127.0.0.1', () => {
  console.log('[rinze-brain] http://127.0.0.1:' + cfg.port + '/v1  路由=' + cfg.route)
  console.log('[rinze-brain] 本地=' + cfg.model + '  云端=' + (appCloudReady() ? readAppCloud().model : '未配置'))
})
