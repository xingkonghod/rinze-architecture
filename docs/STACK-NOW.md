# 凛世：当前完整技术栈（2026-10-29 实测）

这份是**实测快照**，不是设计文档。每条数字都是当天从运行中的机器上读的。
重跑方法写在每节末尾。

---

## 一、总览

```
AIRI 0.12.0 (Electron) ──HTTP──> brain :11500 ──┬─> llama.cpp :11600 （本地 4B + 视觉）
   前端·脸·嘴                                    └─> DeepSeek 云端（长问题）
                                    │
                     ┌──────────────┼──────────────┐
                  :8089 TTS代理   :8090 ASR      eye.js
                     │                │              │
                  :8088 Irodori   faster-whisper  截图→视觉模型
```

显存一共 8151 MiB，怎么分是这套栈最紧的约束，见第六节。

---

## 二、模型层

| 项 | 值 |
|---|---|
| 运行时 | llama.cpp `0.7.0-dev` build **11669**，commit `620d2225c` |
| 编译 | Clang 20.1.8 for Windows x86_64 |
| 主模型 | `Qwen3-VL-4B-Q4_K_M.gguf` 2382 MB |
| 视觉投影 | `mmproj-Q8_0.gguf` 430 MB（F16 是 797 MB，量化省 367） |
| 安全适配器 | `safety-v5-lora.gguf` 63 MB（**已挂载**） |
| 上下文 | `-c 6144`（`/props` 确认 `n_ctx: 6144`） |

启动参数：

```
-m Qwen3-VL-4B-Q4_K_M.gguf  --mmproj mmproj-Q8_0.gguf  --mmproj-offload
-ngl 99  -c 6144  -b 2048  -ub 1024  -fa on
-ctk q8_0  -ctv q8_0  --jinja  -np 1  --metrics
--host 127.0.0.1 --port 11600  --no-warmup
--lora safety-v5-lora.gguf
```

**几个参数的理由**（都有实测支撑，不是默认值）：
- `--mmproj-offload`：视觉编码器放 GPU。不加的话每次看屏幕 9.75 秒里有 9.2 秒在 CPU 上，加了 0.86 秒
- `-ctk/-ctv q8_0`：KV cache 量化，省显存
- `-fa on`：flash attention
- `-np 1`：单并发，配合 `EMPTY_CACHE` 那套显存策略

重跑：`llama-server.exe --version` 和读进程命令行。

---

## 三、大脑层

| 文件 | 行数 | 作用 |
|---|---|---|
| `brain.js` | 24 | 装配入口 |
| `brain/index.js` | 776 | 主处理：本地 agent 循环、云端直连、流式、守卫 |
| `server.js` | 129 | HTTP：/health /stats /v1/models /chat/completions |
| `llm.js` | 231 | 统一层：`chat()` / `chatLogprobs()`，屏蔽 llama.cpp 与 OpenAI 差异 |
| `upstream.js` | 73 | 后端调用（云端 / 本地），带用量记账 |
| `memory.js` | 749 | SQLite + FTS5 检索、压力、每日摘要 |
| `agent.js` | 589 | 自己的执行器（不依赖 DSH） |
| `tools.js` | 653 | 工具定义与执行 |
| `eye.js` | 195 | 定时截屏 → 视觉模型 → `shared/eye.json` |

**零依赖**：只用 Node 内置模块，没有任何 npm 依赖（`package.json` 里 dependencies 为空）。

**实测延迟**：

```
brain 全链路      0.73 s
直连 llama        2.06 s   <- 比走 brain 还慢
```

直连反而慢，是因为 brain 层带提示词缓存（同一轮对话复用 KV）。这个数字说明**加一层大脑没有引入延迟开销**。

---

## 四、语音层

### TTS（说话）

| 项 | 值 |
|---|---|
| 引擎 | Irodori-TTS-v4-Small（2929 MB 权重） |
| 声码器 | Semantic-DACVAE-Japanese-32dim（410 MB） |
| 位置 | `<local-path>，6 GB） |
| 服务 | `:8088`，OpenAI 兼容 `/v1/audio/speech` |
| 代理 | `tts-cors.js` 在 `:8089`，补 CORS + 清洗文本 + 固定 seed |

**关键设置（`.env`）**：

```
IRODORI_MODEL_DEVICE=cuda
IRODORI_PRELOAD=true
IRODORI_EMPTY_CACHE_INTERVAL=1800
```

`EMPTY_CACHE_INTERVAL` 原来是 10 —— **这是当天最大的性能 bug**：
空闲 10 秒就把模型卸掉，每说一句话都要重载 50 秒。
改成 1800 之后：**43–86 秒 → 7 秒**。

**空闲回收**：`tts-cors.js` 里做，说完话 5 分钟自动杀进程腾显存（见第六节）。

### ASR（听话）

| 项 | 值 |
|---|---|
| 引擎 | faster-whisper 1.2.1 |
| 模型 | `small` |
| 设备 | **cpu** |
| 语言 | ja（默认） |
| 服务 | `:8090`，OpenAI 兼容 `/v1/audio/transcriptions` |

`/health` 实测：`{"ok":true,"model":"small","device":"cpu","loaded":true}`

在 CPU 上跑是刻意的——显存要留给模型和 TTS。

### 耳（主动听）

`ear.py`（408 行），带唤醒词/静音检测/说话人判别。

---

## 五、前端

| 项 | 值 |
|---|---|
| 应用 | AIRI `0.12.0.0`，Electron，exe 225 MB |
| 位置 | `%LOCALAPPDATA%\Programs\airi` |
| 配置 | `%APPDATA%\ai.moeru.airi` |
| 进程 | 8 个（Electron 主进程 + GPU + 渲染 + 工具进程） |
| 实测占用 | RAM 725 MB，**显存约 0** |

AIRI 本身不吃显存（用软件渲染/共享内存），这对我们很重要。

**它连的后端**：brain `:11500`（对话）、TTS 代理 `:8089`（说话）、ASR `:8090`（听话）。

---

## 六、显存账（8151 MiB 怎么分）

这是整套栈最紧的地方。实测几种状态：

| 状态 | 已用 | 空闲 |
|---|---|---|
| 只有 llama + AIRI + 眼 | 4525 | 3375 |
| **TTS 说过话之后** | **7764** | **136** |
| 视觉调用瞬间（+294） | 7658 | 493 |

**崩机线在 7800 左右**（历史上崩过两次）。

三个数字决定了所有设计：
- TTS 模型权重 **3300 MiB**，加载后不释放（`EMPTY_CACHE_INTERVAL` 清的是 torch 缓存块，不是模型）
- 视觉一次 **294 MiB**，连做 5 次不累积
- AIRI **0 MiB**

所以：**TTS 和眼不能同时长期存在**。解法是空闲回收——说完话 5 分钟杀掉 TTS 进程，
下次说话靠 `tts-cors.js` 冷启动（首次约 100 秒，之后 10 秒）。

---

## 七、记忆层

| 项 | 值 |
|---|---|
| 存储 | SQLite `data/rinze.db` |
| 表 | `episodes`（带 FTS5 索引）、`facts`、`daily`、`bond` |
| 当前 episodes | **254** |
| 当前 facts | **2**（工作=写代码；称呼=制作人先生） |
| 认识天数 | 2 天（first_met 2026-10-28） |
| 累计轮次 | **227** |
| 压力状态 | **warn**（15316 字符 > 阈值 12000） |

**压力到 hard（24000 字符）会自动整理**：把 2 天前的 episodes 压成每日摘要，
清空 detail 但保留条目。

**检索打分**是三项加权（Generative Agents 的做法）：

```
relevance（FTS5 bm25） + recency（0.995^小时） + importance（库里的字段）
各项 min-max 归一化后相加，trust（来源可信度）当乘数
```

---

## 八、安全层

| 层 | 行数 | 管什么 |
|---|---|---|
| `pfi.js` | 59 | 外部内容不能当参数用（注入特征检测） |
| `critic.js` | 333 | 云端判断动作是否符合用户意图 + 本地硬底线 |
| `shellallow.js` | 162 | 命令白名单（确定性，不认识就拒） |
| `audit.js` | 38 | 审计日志（不拦截） |

另有诚实层（不算安全层）：`askHonestStatus`（没做成不许说做成）、
`groundInFacts`（不许给事实添油加醋）。

**当前配置**：`accessMode=full`、`criticEnabled=true`，所以云端 critic 在管；
PFI 让位但当 critic 降级时会接管。

模型侧还有 `safety-v5-LoRA`，实测把攻击成功率从 43% 降到 1%，误拒 0%。

---

## 九、技能

19 个技能（`skills/`），2 个候选（`skills-candidates/`，模型从失败里提的，需人工过）。

---

## 十、资源现状（写这份时）

```
显存   7764 / 8151 MiB   空闲 136   （TTS 刚说过话，5 分钟后自动回收）
内存   1.0 GB / 15.4 GB   紧
CPU    RTX 5060 Laptop / Intel Ultra 9 275HX 24 核
```

**RAM 是现在最紧的资源**（1 GB 可用），主要是 python 2151 MB（TTS+ASR+耳）
＋ Edge 1345 MB ＋ AIRI 725 MB ＋ node 704 MB。

---

## 十一、仓库

```
146 次提交     776 个 tracked 文件     107 个单测
```

`npm test` 会跑单测 + **强制检查变更日志**（改代码不写 `docs/CHANGELOG.md` 就失败）。
