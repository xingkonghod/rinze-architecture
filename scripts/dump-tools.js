'use strict'
// 导出真实工具 schema（训练数据从这生成，避免和定义漂移）。
// 用法：node scripts/dump-tools.js

const { ALL_TOOLS } = require('../tools/index')
process.stdout.write(JSON.stringify(ALL_TOOLS, null, 2))
