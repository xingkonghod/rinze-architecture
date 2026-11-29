# Rinze — local desktop AI companion (reference architecture)

一个**本地运行的桌面陪伴 AI**参考架构：LLM 大脑 + 零样本 TTS + Live2D 前端 + 看屏幕/控桌面工具 + 记忆/安全层。
单人自用研究项目，**非官方、与任何游戏/角色权利方无关**。

> 本仓库只包含**框架、文档与评测**；**不含**音色模型/参考音频/训练数据、人格设定、个人记忆、游戏素材与第三方 Skills 副本。
> 语音能力请自备 Irodori 兼容的零样本参考音频（注意你所在司法辖区对声音克隆与角色 IP 的限制）。

## 亮点

- **8GB 显存也能跑完整链路**（RTX 5060 Laptop 8G 实测）：4B VLM 兼职聊天+视觉、4096–6144 ctx、TTS 常驻 3.7G、ASR 走 CPU。
- **明确的三档硬件升级路径**（8G → 24G → 32G → 48G）：见 [`docs/HARDWARE.md`](docs/HARDWARE.md)（含 KV 缓存公式与游戏预留策略）。
- **四层记忆设计**（工作/情节/语义/关系，SQLite + FTS5）与召回预算：见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。
- **安全层与评测 harness**：critic 监督、审计日志、注入/越权用例（[`safety/`](safety/README.md)、[`docs/SAFETY.md`](docs/SAFETY.md)）。
- **25+ 工具**：computer（键鼠/看屏）、browser、run_code、run_shell、skills、记忆、提醒、天气/日历。

## 架构（简图）

```text
AIRI / Live2D 前端（Electron，独立安装）
   │  OpenAI 兼容 /v1
   ▼
brain 网关（人格 / 本地-云端路由 / 工具调度 / 确认与 critic）
   ├─ llama.cpp  → 本地 4B–14B VLM（聊天 + 视觉）
   └─ 云端 LLM   → 长文 / 技术问题 / critic（可选，需自备 key）
eye（定时截屏 → VLM）· ear（麦克风 → ASR → brain → TTS → 播放）
memory（SQLite + FTS5：episodes / facts / bond / daily）
```

## 快速开始（降级模式：无音色、无个人数据）

1. 安装外部依赖（本仓库不含）：[AIRI](https://github.com/moeru-ai/airi)（Live2D 前端）、
   [Irodori TTS Server](https://github.com/)（Apache-2.0，语音合成）、llama.cpp + Qwen3-VL（本地模型）。
2. 复制 `configs/example.json` → `config.json`，按需改端口/模型；**云端 key 放 `%APPDATA%\rinze-desktop\config.json`，不要提交**。
3. 启动 brain：`start-brain.cmd`（或 `node brain.js`）。
4. 自检：`powershell -NoProfile -File selftest.ps1`；测试：`npm test`；安全评测：`npm run safety`。

## 文档导览

见 **[`docs/INDEX.md`](docs/INDEX.md)**（按任务查：架构 / 硬件预算 / 安全 / 记忆 / 评测 / 踩坑 / 训练）。

**训练与未公开内容**：[`docs/TRAINING.md`](docs/TRAINING.md) —— 三条 LoRA（音色 / 工具调用 / 安全）的复现步骤、
实测数据、评测方法，以及**没有放出来的东西**（音色语料/权重、人格、记忆、训练数据、第三方 Skills 等）及原因。

## 许可证与声明

- 本仓库代码：**AGPL-3.0**（见 `LICENSE`）。
- 第三方：AIRI、Irodori TTS（Apache-2.0）、llama.cpp、Qwen、faster-whisper、ECAPA 等，见 [`NOTICE`](NOTICE)。
- **不包含**任何游戏素材、角色音色、声优音频、个人对话记忆；使用本仓库造成的任何账号/合规风险由使用者自负。
- 本项目为**个人研究**，不提供技术支持、不用于商业用途、不用于游戏作弊或绕过平台规则。
