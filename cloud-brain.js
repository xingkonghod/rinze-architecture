'use strict'
// 独立云端接口：同一个 brain 逻辑，强制走云端，监听 11501。
// 本地 brain（11500）关掉后，AIRI 把接口地址指到 http://127.0.0.1:11501/v1 即可继续文字对话。
// 不加载本地模型，不依赖 11600；与本地 brain 共用同一个 token 和 shared/ 记忆。

process.env.RINZE_ROUTE = 'cloud'
process.env.RINZE_BRAIN_PORT = process.env.RINZE_CLOUD_PORT || '11501'
process.env.RINZE_SINGLETON = 'brain-cloud'

require('./brain')
