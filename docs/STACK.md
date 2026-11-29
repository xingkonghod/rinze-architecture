# 技术栈归档（现状快照）

写于 2026-10-28 10:45 · 对应提交 `3d1bac6`
工作区另有未提交改动：`ambient`（weather/calendar）、ASR/ear 调整、persona 等；下文会标注。

> 这份是**现状**，不是目标。目标架构见 `ARCHITECTURE.md`。
> 所有数字都是实测或从环境读出来的，不是估计。

---

## 〇、这次更新（相对 10-28 01:20 版）

| 变化 | 现状 |
|---|---|
| 听觉闭环 | ASR 服务 `:8090` + `ear.py`，faster-whisper small（当前 CPU int8；GPU 版实测 0.28-0.34 秒 / 2 秒音频） |
| 采样参数 | 带工具请求 `temperature=0`；纯聊天按 Qwen3-VL 推荐 temp 1.0 / top_p 1.0 / top_k 40 / presence 1.5 |
| TTS 稳定化 | 固定 `seed=42`；`<voice-adapter>` 由代理层自动注入 |
| 工具 | 已提交 17 个；工作区新增 `weather` / `calendar`（`tools/ambient.js`，未提交）→ 19 个 |
| 工作记忆 | `store/recent.js`：`KEEP=1`、`TEXT_LIMIT=300`、10 分钟；刻意压小，避免 system 过长 |
| 论文 | 292 篇 / 1158 MB，归档 `docs/PAPERS.md` |
| 文档 | 9 份（新增 `PAPERS` / `SAFETY` / `RESEARCH-2024-2026`） |

---

## 一、机器

| 项 | 值 |
|---|---|
| GPU | NVIDIA GeForce RTX 5060 Laptop GPU，**8151 MiB** |
| 驱动 | 617.42 |
| 屏幕 | 3840×2160 **@200% 缩放**（坐标计算必须按物理像素，DPI 是历史踩坑点） |
| 内存 | 15.4 GB |
| 系统 | Windows 11 |

## 二、运行时版本

| 组件 | 版本 |
|---|---|
| Node.js | v24.20.0 |
| Python | 3.10.11 |
| PyTorch | 2.11.0+cu128（CUDA 12.8） |
| transformers | 5.20.2 |
| peft | 0.21.2 |
| accelerate | 1.15.0 |
| bitsandbytes | 0.50.2 |
| Ollama | 0.40.11 |
| faster-whisper | 1.2.1（ASR；当前 CPU int8，可切 GPU） |
| speechbrain | 1.1.2（ECAPA 音色评测） |
| pypdf | 6.21.3 |

> **注意**：PyTorch 各后端互斥。`2.11.0+cu128` 没有 XPU，`torch.xpu.is_available()` 为 False。
> 一个进程无法同时用独显和核显。

## 三、服务与进程

| 服务 | 端口 | 实现 | 显存 |
|---|---|---|---|
| **AIRI** | — | Electron 前端，透明置顶 + 点击穿透 | 0 |
| **brain** | 11500 | Node，`brain.js` 装配（主逻辑在 `brain/index.js`） | 0 |
| **Irodori TTS** | 8088 | Python，`irodori_openai_tts` | 3729 MB（合成后常驻） |
| **TTS 代理** | 8089 | Node `tts-cors.js`，补 CORS + 注入 seed/LoRA | 0 |
| **ASR** | 8090 | Python `asr_server.py`，faster-whisper small | 0（当前 CPU；GPU 可切） |
| **Ollama** | 11434 | 4B 聊天 + 视觉 | ~2500 MB |
| **ASR** | 8090 | faster-whisper small（CPU），OpenAI 兼容 | 0 |

记忆库：`data/rinze.db`（SQLite + FTS5），四张表 episodes/facts/bond/daily。
| DSH（可选） | 3080 | 复杂任务委派 / 当前 Web 界面 | 0 |
| 耳朵 | — | `ear.py`：麦克风 → 断句 → ASR → brain → TTS → 播放 | 0 |

**启动顺序**：Ollama → Irodori → TTS 代理 → brain → ASR → ear → AIRI

`ear.py` 的断句用能量阈值 + 迟滞，不引入 VAD 模型；热启动约 8.3 秒（4.6 秒的话，brain 1.8s + TTS 2s + 播放）。

## 四、模型清单

### 在用

| 用途 | 模型 | 位置 |
|---|---|---|
| 聊天 + 视觉 | `qwen3-vl:4b-instruct-q4_K_M` | Ollama |
| 云端推理 | `deepseek-v4-pro`（另有 `deepseek-flash`） | API |
| 语音合成 | Irodori-TTS-v4-Small + `<voice-adapter>` | HF 缓存 + 本地 LoRA |
| 说话人嵌入 | `spkrec-ecapa-voxceleb` | `~\ecapa-model\` |
| ASR | faster-whisper small | 本地缓存；当前 CPU int8，GPU 可切 |

### Ollama 里其他（未在用）

```
qwen3-vl:2b-instruct-q4_K_M   qwen3-vl:2b   qwen3-vl:8b-instruct-q4_K_M
rinze-qwen3:8b（旧的 8B 人格模型，已退役）   qwen2.5:7b   qwen3:8b
```

## 五、显存实测

| 状态 | 占用 |
|---|---|
| 全空 | 39 MB |
| + TTS（合成过一次） | 3729 MB |
| + 4B 聊天（num_gpu=28, ctx 4096） | **6256 MB（77%）** |
| + 视觉推理峰值 | 6280 MB |
| **85% 红线** | **6928 MB** |
| 蓝屏区间 | ~7800 MB（96%，历史三次 0x00020001） |

**当前实测（本次更新时，TTS + 4B + LoRA/眼睛等）**：**7122 / 8151 = 87%**，已经超过 85% 红线。
跑训练、视觉重活或另一个模型前，先卸模型；不要把 87% 当成安全余量。

**推理参数**：`num_gpu=28`（部分层进显存换速度）、`num_ctx=4096`、`keep_alive=5m`。

带工具的请求 `temperature=0`；纯聊天用 `config.local.chatOptions`（1.0 / 1.0 / 40 / 1.5）。

> `NUM_CTX` 不能低于 4096。工具定义约 2400-3200 token，2048 时 Ollama 会从**前面**截断，
> 把 persona 切掉，表现是"她突然变成通用助手还带 emoji"。

## 六、配置

`config.json`（brain 与 TTS 代理共享；ASR 用环境变量）：

```json
{
  "brain":  { "port": 11500, "route": "auto", "keepAlive": "5m" },
  "local":  {
    "model": "qwen3-vl:4b-instruct-q4_K_M",
    "visionModel": "qwen3-vl:4b-instruct-q4_K_M",
    "ollama": "http://127.0.0.1:11434",
    "numCtx": 4096,
    "numGpu": 28,
    "chatOptions": { "temperature": 1, "top_p": 1, "top_k": 40, "presence_penalty": 1.5 }
  },
  "eye":   { "intervalMs": 15000 },
  "tts":   {
    "proxyPort": 8089,
    "upstream": "http://127.0.0.1:8088",
    "seed": 42,
    "voice": "rinze",
    "loraAdapter": "<local-path>"
  },
  "cloud": { "model": "deepseek-v4-pro" }
}
```

环境变量覆盖：

```
RINZE_MODEL  RINZE_VISION_MODEL  RINZE_ROUTE  RINZE_KEEP_ALIVE
RINZE_NUM_CTX  RINZE_NUM_GPU  RINZE_OLLAMA  RINZE_VISION_HOST
RINZE_EYE_INTERVAL  RINZE_EYE_HOST  RINZE_EYE_MODEL
RINZE_TTS_PROXY_PORT  RINZE_TTS_UPSTREAM  RINZE_TTS_SEED  RINZE_TTS_LORA
RINZE_ASR_PORT  RINZE_ASR_MODEL  RINZE_ASR_DEVICE  RINZE_ASR_COMPUTE  RINZE_ASR_LANG
```

ASR 默认：`small` / `cpu` / `int8` / 默认语言 `ja`；口音混合时调用方传 `language=auto`。
GPU 模式要先给 PATH 加 `torch\lib`，再设 `RINZE_ASR_DEVICE=cuda`；b990c24 的 0.28-0.34s 是 GPU 实测。

## 七、代码结构

```
brain.js          21 行    只做装配：require + listen
config.js         96       读 config.json + 环境变量
router.js         57       本地/云端路由；追问留在本地的规则
text.js          114       isTask 判断、文本处理
upstream.js       42       上游调用 + 采样参数
lib.js            38       小工具（readText/wait/brainLog…）
server.js         88       HTTP 入口
brain/index.js   416       本地 agent 循环、云端直连、确认策略
persona/                   人设拼装（persona.md + 记忆 + 工具说明 + 环境）
  index.js        60
  time.js         37
store/                     对话存储
  transcript.js   21
  recent.js       59       KEEP=1 / 300 字 / 10 分钟
tools.js         588       基础工具定义与执行
tools/                     17 个已提交工具 + 2 个进行中（ambient）
  index.js                  聚合
  computer.js    243        点/打字/按键/看屏幕
  browser.js     132        开网站
  dsh.js         172        委派 DSH
  code.js        155        跑代码 + 技能
  ambient.js     289        weather/calendar（未提交）
asr_server.py    116       本地 ASR，OpenAI 兼容
ear.py           277       麦克风 → ASR → brain → TTS
test/             32 个测试（5 个套件）
skills/           19 个技能
docs/             9 份文档
shared/           运行时（便条、日志、calendar.json、recent-tools.json）
```

历史：重构前 `brain.js` 是 1392 行，还带着一套已退役的 Electron 桌宠（1396 行）。
本次重构把它拆成装配入口 + `brain/index.js` + `persona/` + `store/` + `tools/`。

## 八、19 个工具

| 组 | 工具 |
|---|---|
| 文件 | `list_dir` `read_file` `find_file` `write_file` `run_shell` |
| 电脑 | `computer`（click_text / type / type_slow / key / look） `browser_open` |
| 干活 | `run_code` `dsh_task` `list_skills` `run_skill` |
| 生活 | `open_app` `leave_note` `remind_in` `read_clipboard` `read_errors` `web_search` |
| 环境 | `weather`（无参数，查所在地） `weather_at`（指定城市） `calendar` |
| 记忆 | `remember`（主动记） `recall`（查旧事） |
| 环境（未提交） | `weather` `calendar` |

前 17 个已提交；`weather` / `calendar` 在 `tools/ambient.js`，工作区可用但还没提交。

## 九、训练资产

全部在 `<local-path>

| 资产 | 大小 | 成绩 |
|---|---|---|
| `train/<voice-adapter>` | 302 MB | **ECAPA 0.6138 → 0.6515**（+0.038，天花板约 0.69） |
| `train/lora-toolcall-fmt` | 126 MB | **工具调用 89% → 94%**（18 用例） |
| `train/lora-toolcall-v2` | 126 MB | 旧 prompt 格式训练，**已作废** |
| `papers/` | 1158 MB / **292 篇** | 论文语料库；归档见 `docs/PAPERS.md` |
| `corpus/` | 1502 wav | 音色语料 |
| `latents/` | 1502 .pt | DACVAE 编码 |
| `asr/` | — | 转写、训练、评测脚本 |

**训练用的官方脚本**：`<local-path>）

## 十、关键经验（踩过的坑）

| 坑 | 结论 |
|---|---|
| 显存 >85% | 拖垮驱动 → 整机蓝屏（0x00020001）。训练要设 `set_per_process_memory_fraction(0.88)` |
| `num_workers` 默认 16 | dataloader 进程泄漏吃光内存（MemoryError），必须设 0 |
| 多个 TTS 实例 | 每个各加载一份模型，3 个就是 7.8 GB。重启必须先杀旧进程 |
| Ollama 里的 `ADAPTER` | 已不支持 LoRA，部署要走 GGUF 转换 |
| `CODEC_PRECISION` | 只接受 fp32 / bf16，fp16 报错 |
| 训练和推理的 prompt 格式 | 必须完全一致。曾用自拼格式训练，基线测出 28%；换官方模板后是 89% |
| PowerShell 5.1 读脚本 | `.ps1`/`.cmd` 按 ANSI 读，**脚本必须纯 ASCII** |
| ASR 找不到 `cublas64_12.dll` | 必须在 import ctranslate2 前把 `torch\lib` 加进 PATH |
| WinError 1314 | 普通用户不能建符号链接，HF 相关要绕 |
| 按名字杀进程 | 模糊匹配会杀掉训练进程和自己，一律用精确 PID |
| 工具定义吃上下文 | 19 个工具 + system 已接近 4096 的舒适上限，新增工具要算 token |

## 十一、缺口

| 缺 | 影响 | 依据 |
|---|---|---|
| **长期记忆** | 只有最近 1 条工具结果（10 分钟），跨天仍失忆 | agent-memory 9 篇 + `PAPERS.md` |
| **唤醒词 / 回声消除** | 耳朵能听，但没有唤醒词；外放时可能自激 | 工程缺口 |
| **主动（心跳）** | 没人说话时是死的 | 论文基本没覆盖，靠工程 |
| Live2D 凛世 | 还是 AIRI 默认模型 | 美术问题，论文帮不上 |
| 视觉速度 | 单次约 11.8 秒 | small-vlm 剪枝三篇，但 Ollama 不支持 |
| **系统级权限** | 只有设计稿，代码没写；默认拒绝写/命令 | `SAFETY.md`（草案） |

## 十二、文档索引（9 份）

| 文档 | 作用 |
|---|---|
| `STACK.md` | 本文件：现状技术栈 |
| `ARCHITECTURE.md` | 目标架构 + 路线图（**不是现状**） |
| `SAFETY.md` | 安全设计草案（未实施） |
| `RESEARCH-2024-2026.md` | 2024-2026 论文读后结论 |
| `PAPERS.md` | 292 篇论文按"用在哪"归档 |
| `HISTORY.md` | 决策流水、踩坑记录、实测数据 |
| `PLAN.md` | 训练与能力建设规划 |
| `REFACTOR-CHECKLIST.md` | 重构清单（已完成） |
| `REVIEW-BRIEF.md` | 审查交接说明（已完成） |

## 十三、常用命令

```powershell
# 服务状态
foreach ($p in @(11500,8088,8089,8090,11434)) { "$p : $((Test-NetConnection 127.0.0.1 -Port $p -WarningAction SilentlyContinue).TcpTestSucceeded)" }

# 显存
nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader

# 测试（32 个）
npm.cmd test

# ASR 健康
curl.exe -s http://127.0.0.1:8090/health

# 听一句（不走麦克风）
python ear.py --text "你好"

# 卸载 Ollama 模型（腾显存）
curl -s -X POST http://127.0.0.1:11434/api/generate -H "Content-Type: application/json" -d '{"model":"qwen3-vl:4b-instruct-q4_K_M","keep_alive":0}'

# 合成一句（经代理，自动带 seed 和音色适配器）
curl -s -X POST http://127.0.0.1:8089/v1/audio/speech -H "Content-Type: application/json" -d '{"model":"irodori-tts","input":"……您回来了。","voice":"rinze"}' -o out.wav
```
