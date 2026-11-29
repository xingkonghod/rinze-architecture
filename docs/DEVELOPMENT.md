# 开发说明（公开版）

## 目录

```text
brain.js           装配入口（读配置、起 HTTP 服务）
brain/index.js     主处理：本地 agent 循环、云端直连、流式、确认策略
server.js          HTTP：/health /stats /v1/models /v1/chat/completions
config.js          配置装载（config.json + RINZE_* 环境变量覆盖）
router.js          本地/云端路由规则
tools.js           基础工具定义与执行
tools/             工具实现（computer/browser/code/dsh/memory/ambient/agent）
persona/           system prompt 组装 + 时间感（example-persona.md 为示例人格）
store/             对话流水/最近上下文
eye.js             定时截屏 → 视觉模型
hands.js           键鼠参数归一化（底层 hands.ps1）
tts-cors.js        TTS CORS 代理（补 CORS、注入 seed/音色适配器）
asr_server.py      本地 ASR（OpenAI 兼容）
ear.py             麦克风 → ASR → brain → TTS → 播放
memory.js          记忆读写（SQLite + FTS5）
critic.js / audit.js  安全监督与审计
panel/             本地 Web 面板
test/              node:test 套件
scripts/           基准与工具脚本
safety/            安全评测 harness（用例/打分/导入）
docs/              全部文档（见 docs/INDEX.md）
```

## 开发红线

- 改完 JS 先 `node --check`，再 `npm test`；
- `.ps1`/`.cmd` 保持纯 ASCII（PowerShell 5.1 按 ANSI 读）；
- 显存 >85% 先卸模型再跑重活；
- 不要按进程名杀 `node`/`python`/`electron`（精确 PID）；
- 云端 key 只放 `%APPDATA%\rinze-desktop\config.json`，不入库、不打印。

## 常用命令

```powershell
npm test                 # node:test
npm run safety           # 安全评测（不执行真实动作）
powershell -NoProfile -File selftest.ps1
powershell -NoProfile -File status.ps1
python scripts/bench-peak-vram.py   # 显存峰值基准
```
