'use strict'
// brain 侧工具聚合：基础工具（TOOL_DEFS）+ computer / browser / dsh / code / skills。

const { TOOL_DEFS, runTool } = require('../tools')
const computer = require('./computer')
const browser = require('./browser')
const dsh = require('./dsh')
const code = require('./code')
const ambient = require('./ambient')
const memTools = require('./memory')
const agentTools = require('./agent')

const ALL_TOOLS = [
  ...TOOL_DEFS,
  ...code.SKILL_TOOLS,
  ...code.CODE_TOOLS,
  ...computer.COMPUTER_TOOLS,
  ...browser.BROWSER_TOOLS,
  ...dsh.DSH_TOOLS,
  ...ambient.AMBIENT_TOOLS,
  ...memTools.MEMORY_TOOLS,
  ...agentTools.AGENT_TOOLS,
  // 2026-11-01 起 DSH 收费；多步任务统一走自建 agent_task。
  // 模块保留（手工 CLI 还能用），但不给模型看到 dsh_task。
].filter((d) => d.function?.name !== 'dsh_task')

module.exports = {
  LOCAL_TOOL_DEFS: TOOL_DEFS,
  ALL_TOOLS,
  runTool,
  COMPUTER_TOOLS: computer.COMPUTER_TOOLS,
  runComputer: computer.runComputer,
  BROWSER_TOOLS: browser.BROWSER_TOOLS,
  runBrowser: browser.runBrowser,
  DSH_TOOLS: dsh.DSH_TOOLS,
  runDshTool: dsh.runDshTool,
  CODE_TOOLS: code.CODE_TOOLS,
  runCode: code.runCode,
  SKILL_TOOLS: code.SKILL_TOOLS,
  runSkillTool: code.runSkillTool,
  AMBIENT_TOOLS: ambient.AMBIENT_TOOLS,
  runAmbient: ambient.runAmbient,
  MEMORY_TOOLS: memTools.MEMORY_TOOLS,
  runMemory: memTools.runMemory,
  AGENT_TOOLS: agentTools.AGENT_TOOLS,
  runAgentTool: agentTools.runAgentTool,
}
