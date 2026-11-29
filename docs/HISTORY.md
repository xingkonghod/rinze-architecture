# 历史记录（决策流水，原 docs/NEXT.md）

> 这是按时间记的流水账：踩过的坑、做过的决定、验证数据。结论已抽到 `docs/ARCHITECTURE.md`，日常入口是 `README.md`。

---

# 明天的任务清单（写于 2026-10-26 01:30）

## 现在的状态

```
DSH        :3080   在线        ← 你现在用的界面
Ollama     :11434  在线        qwen3-vl:8b-instruct-q4_K_M 全包（聊天 + 看图）
brain      :11500  在线        人格 / 记忆 / 时间感 / 路由 / 工具 / 眼睛
eye        常驻              每 15 秒截屏，画面没变就跳过
核显实例    :11436  已停用      留给 TTS
Irodori    :8088   未启动      装了一半
```

资源：内存空闲 3.5G / 15.4G，显存 6.6G / 8.1G，页面文件 2.2G。
自启：启动文件夹 `RINZE.lnk` → `rinze-boot.vbs` → 拉起 brain + eye。

## 一、已经做完的（不用再碰）

### 这一轮（10-25 深夜）

- 19 个技能装好，外挂式：`list_skills` 看清单，`run_skill` 交给执行器，她只拿结果
- 代码执行器 `run_code`（Python / Node，20 秒超时，日志 `shared/code.log`）
- **工具循环必须走原生 `/api/chat`**：qwen3 模板输出 `<tool_call>` XML，Ollama 只在原生接口解析，走 `/v1` 会当正文吐出来
- 系统提示补了主目录和桌面路径（之前她给的是 macOS 的 `/Users/your-username/Desktop`）
- 眼睛抢模型：brain 忙时写 `shared/brain.busy`，eye 看到就跳过
- 云端路径不再注入工具说明（之前会让模型凭空写 `<tool_call>`）
- 时间差改成「背景信息，禁止提及」，防止她说「我等了您」
- 单模型方案：省 1.68G 内存，页面文件从 10.4G 降到 2.2G

### 上一轮（10-25 凌晨）

- P1-4 键鼠闲置不再直接拒绝确认框
- 敏感文件硬拦截（`config.json` / `.ssh/id_*` / `.aws/credentials`）
- 伪工具标签兜底（`<set_mood>` 写进正文时剥掉并救回数值）
- 提醒落盘 + `list()` / `remove()`，15 条用例全过
- 头发持久化 bug、`remind_in` 文案、`open_app` 描述

## 二、明天要做的

### P0 · AIRI 指向 brain

AIRI → 设置 → **服务来源** → Ollama → Base URL：

```
http://127.0.0.1:11500/v1/
```

然后 **机体模块 → 意识** → 模型选 `qwen3-vl:8b-instruct-q4_K_M`。

不指过来的话，AIRI 里没有人格、没有记忆、没有眼睛、没有路由——只是个普通聊天框。

### P0 · Irodori TTS 装完（她还不会出声）

卡在三处：

1. **Smart App Control 拦了 venv 里的 `.exe`** → 改用 `.venv\Scripts\python.exe -m irodori_openai_tts`
2. **模型要从 HuggingFace 下**，直连不通 → 开代理，或把 `IRODORI_HF_CHECKPOINT` 指到本地
3. **缺参考音频**：一段凛世的干净语音（几秒~120 秒，无 BGM），放 `Irodori-TTS-Server\voices\`

⚠️ Irodori 是**日语专用**，用它她以后就说日语。中文喂进去会念糊。

### P1 · 冷启动 14 秒

模型闲置 5 分钟被 Ollama 卸载，第一句话要等加载。三选一：
- 接受（显存能还给别的程序）
- `OLLAMA_KEEP_ALIVE` 调到 15–30 分钟
- 让 eye 定期喂一下保持常驻（会一直占显存）

### P1 · 「用工具」场景她不转述结果

已经加了 `voiceFromResults`（工具跑完后单独一次调用，只负责说结论）。文件类有效，但部分场景仍会说「我稍后帮您整理」。

要按实际输出调，不要盲改提示词。

### P2 · deskop-rinze 的 `config.json` 要不要指向 brain

改了桌宠和 AIRI 共用一套脑子。但这要动 `apiBase`，按项目规矩要用户点头。

### P2 · 游戏模式

打游戏时显存不够：
- 自动检测剩余显存，切 `qwen3:1.7b`（约 1.4G，本地免费）
- 或全下线走云端

还没做。

### P3 · 语音输入（ASR）

whisper.cpp 跑 CPU，不占显存。完全没开始。

### P3 · 记忆系统（`memory.js`）

规格来自《陪伴型 AI 最容易出的六个问题》：

1. **命中 ≠ 注入**：一轮取 top 2，情绪命中 +3；落选的进 suppression，记下差多少分
2. **频率不进排序**：`mention_count` 上限 10，只用于防反刍；内部召回不算提及
3. **情绪不进排序**：`score = w_layer*layer + w_int*intensity + w_imp*ln(1+cited)`
4. **衰减**：45 天半衰期，起点 `last_touched`
5. **扩散一层**，不加票、不加预算
6. **呈现**：一次一件、问过程不问结果、没印证过的不用确定语气

数据放 `shared/scenes.json`，零依赖。

## 三、踩过的坑（别再踩）

| 坑 | 说明 |
|---|---|
| **Smart App Control 强制模式** | 拦用户目录下未签名的 exe / dll。装 Python 包用 `python -m`，别用 `Scripts\*.exe` |
| **不要按进程名杀 node** | `Get-CimInstance ... -like '*brain.js*' \| Stop-Process` 会打断 DSH 自己的 job runner，报 `Windows Job runner exited with exit code 4294967295`。更坑的是**按 PID 杀也可能误杀**（`Get-NetTCPConnection` 拿到的 OwningProcess 会过时）。结论：harness 在跑的时候**别动 node 进程**，宁可让它多开一个也不要杀 |
| **PowerShell 脚本只能写英文注释** | PS 5.1 按 ANSI 读 .ps1，中文注释会让整个文件解析失败（`capture.ps1` 踩过） |
| **DPI 缩放 200%（最坑的一个）** | 这台机器 3840×2160 / 200%。**碰屏幕坐标的 PowerShell 必须第一行 `SetProcessDPIAware()`**，否则：截图只截到左上角 1/4（她"看不见"右边半个屏幕），`SetCursorPos` 坐标被自动乘 2（点哪儿都偏一倍）。`capture.ps1` / `hands.ps1` / `screen.ps1` 都已处理 |
| **`hands.act()` 必须自己量屏幕** | 不量就默认 1920×1080，4K 屏上坐标全错。已在 `act()` 里加 `if (!measured) await measureScreen()` |
| **Ollama `/v1` 不解析 tool_calls** | 工具循环必须用 `/api/chat` |
| **核显没有独立显存** | 核显的"显存"就是内存条，模型放核显 = 占系统内存，还抢内存带宽 |
| **iGPU 首次视觉编码要 30 秒** | Vulkan 上编码器的一次性初始化，热身一次就没了 |

## 四、常用命令

```powershell
# 暂停眼睛（看隐私内容时）
New-Item '<local-path>' -ItemType File
Remove-Item '<local-path>'

# 看她最近看到什么
Get-Content '<local-path>' -Encoding UTF8

# 最近的动作和代码
Get-Content '<local-path>' -Tail 10
Get-Content '<local-path>' -Tail 5

# brain 健康检查
curl.exe -s http://127.0.0.1:11500/health
curl.exe -s http://127.0.0.1:11500/stats

# 重启 brain（按端口，不要按进程名）
$p = (Get-NetTCPConnection -LocalPort 11500 -State Listen).OwningProcess
Stop-Process -Id $p -Force
Start-Process node -ArgumentList 'brain.js' -WorkingDirectory '<local-path>' -WindowStyle Hidden
```

## 五、两个提醒

- 改 `persona.md` **立即生效**，不用重启——brain 每次请求都重读
- 说日语这件事要用户拍板，因为会影响人格的语气

## 红线（跨人格）

不写病娇 / 占有 / 威胁 / 自伤；不模拟「以自己受损为前提」的情绪。

---

# 2026-10-26 下午补记（用户上课期间做的）

## 一、桌宠退役，AIRI 是唯一前端

- Electron 桌宠（desktop-rinze 的窗口）已关，开机自启项 `electron.app.Electron` 已删
- **代码全部保留**：`tools.js` / `hands.js` / `capture.ps1` 都还在，brain 直接 require
- `rinze-boot.ps1` 现在依次拉起：等 Ollama → brain → eye → AIRI

## 二、眼睛和手都修好了，关键是 DPI

这台机器 **3840×2160 / 200% 缩放**。之前所有碰屏幕坐标的 PowerShell 都没声明 DPI 感知，导致两个后果：

1. `capture.ps1` 只截到左上角 1/4（她"看不见"右边半个屏幕）
2. `SetCursorPos` 的坐标被自动乘 2（点哪儿都偏一倍）

修法：`capture.ps1` / `hands.ps1` / `screen.ps1` 第一行都 `SetProcessDPIAware()`，`hands.js` 的 `act()` 第一次动手前自动量屏幕。

**分辨率分工**（实测出来的）：
- `computer look` → 1920×1080（看内容，4.4s）
- `computer click_text` → 1280×720（找元素，2.5s）
- 点不中 → 自动升级到 1:1 局部抓取（1400×900，等于放大 3 倍）再试一次

## 三、点完回看

`click_text` 现在会截图比对哈希：画面变了才说成功；没变就放大重试；两次都没变就如实说"可能没点中"。

## 四、真浏览器 + 站点表

- `sites.json`：常用站点直接调浏览器打开，**一个字都不打**
- 表里没有的：聚焦浏览器 → Ctrl+T → 一个字一个字敲（`SendInput` + `KEYEVENTF_UNICODE`，绕过中文输入法）→ 回车
- 改 `sites.json` 立即生效，不用重启

## 五、凛世可以驱动 DSH 了

工具 `dsh_task`：把一整件复杂活交给 `dsh headless "<任务>"`，结果回到她手上再由她转述。
需要 `DEEPSEEK_API_KEY`，brain 从云端配置里读出来传给它。

## 六、上下文是所有问题的总开关

**25 个工具的定义 + 系统提示词 ≈ 3100 token，而 num_ctx 只有 2048 → 模型被截断，回复空字符串。**

三处一起修：

- 工具从 16 个减到 10 个（摘掉 `set_mood` / `set_hair` / `vpn_*` / `screenshot` 这些桌宠专用）
- 所有对 Ollama 的请求统一用 `NUM_CTX = 4096`（`brain.js` 和 `eye.js` 都有这个常量，可用 `RINZE_NUM_CTX` 覆盖）
- **只要有一个调用方用了别的 num_ctx，Ollama 就卸载重载，实测每次 11 秒**

修完的效果：眼睛和 brain 交替调用不再重载，**同一句话从 13~15 秒降到 1.9 秒**。

## 七、路由修好了（之前最坑的地方）

AIRI 会在你的话后面塞一段 `[Context]` 运行时提示词，导致消息超长被判成"复杂问题"扔到云端——**云端没有工具，她就只能说话不动手**。这就是"让她操作没成功"的真因。

`cleanUserText()` 现在剥掉 `[Context]`、时间戳、`<|...|>` token。

路由优先级也重排了：

```
带图 → 本地
要动手 → 本地（云端没手）
闲聊倾诉 → 本地（"方案""分析"在闲聊里也会出现）
真技术活 → 云端
超 420 字 → 云端（保护 context，跟显存无关）
```

关键词表补过一轮：加了 `函数|递归|线程|内存|接口|依赖|编译|部署|重构|数据库|框架|性能|优化|正则|并发|缓存|索引|事务|bug|debug`。实测：

```
cloud  这个 Python 函数的递归写法有什么问题
cloud  分析一下 Electron 启动慢的原因
local  今天在公司从早忙到晚，又被叫去改了两版方案，累死了
local  在吗
local  打开哔哩哔哩
```

## 八、常用命令

```powershell
# 一眼看全貌
powershell -NoProfile -ExecutionPolicy Bypass -File <local-path>

# 防黑屏（跑 4 小时以上的活时开）
powershell -NoProfile -ExecutionPolicy Bypass -File <local-path>
Remove-Item <local-path>  # 恢复自动熄屏
```

## 九、凛世能"继续任务"了

`dsh_task` 现在有两个模式：

- `mode=new`：新开一件事交给 DSH，它会返回最终答案
- `mode=continue`：**接着上一次那个会话继续做**（DSH headless 支持 `--session-id`）

会话 id 会自动存在 `shared/dsh-session.json`。实测：

```
[tool] dsh_task {task:"记住数字 7391", mode:"new"}
[tool] dsh_task {task:"问刚才记住的数字是多少", mode:"continue"}
她说: ……7391。
```

所以「让凛世命令 dsh 继续任务」是成立的。注意 DSH 单次跑超过 4 分钟会被 brain 掐掉。

## 十、给 AIRI 接语音（服务已验证可用）

**实测数据：**

| | |
|---|---|
| 首次合成 | 109.5 秒（含下载 + 加载模型） |
| **热态合成** | **2.7 秒 / 3.3 秒音频**（比实时快） |
| 格式 | 48kHz / 16bit / 单声道 WAV |
| 样本 | 桌面的 `rinze-voice-test.wav` |

**开关脚本**（显存不够时切）：

```powershell
# 开：占约 2.5 GB 显存
powershell -NoProfile -ExecutionPolicy Bypass -File <local-path>

# 关：显存从 7681MiB 回到 3478MiB
powershell -NoProfile -ExecutionPolicy Bypass -File <local-path>
```

**打游戏 / 看 4K 视频之前一定要 voice-off**，否则 8G 显存被 8B（5.06G）+ TTS（约 2.5G）占满，只剩 470MB。

**启动方式必须是模块形式**，因为 SAC 会拦 venv 里的 `irodori-openai-tts.exe`：

```powershell
cd <local-path>
$env:HTTPS_PROXY='http://127.0.0.1:7897'; $env:HTTP_PROXY='http://127.0.0.1:7897'
.\.venv\Scripts\python.exe -m irodori_openai_tts
```

缺的依赖已补：`safetensors`、`transformers`。**venv 里没有 pip，装包必须用 uv**：

```powershell
uv pip install --python .\.venv\Scripts\python.exe <包名>
```

服务起来后 AIRI 那边填（这三下要你手点，我的点击到不了 AIRI 的设置窗口）：

```
语音合成 → OpenAI 兼容
Base URL: http://127.0.0.1:8088/v1
模型:     irodori-tts
音色:     none        ← voices 目录空着时只能填这个
```

⚠️ **Irodori 是日语专用**，中文文本喂进去会念糊。想要中文得换别的 TTS。

## 十一、还没做的

- 凛世的 Live2D 模型文件还没有，现在用的是 AIRI 自带模型
- 没有参考音频（`voices/` 空），所以声音没有凛世的音色，只是"能出声"
- `brain` 的云端调用目前只在"设置/分类"这类长文本上触发过


---

# 2026-10-26 深夜：凛世的音色克隆

## 一、语音语料怎么来的

用 [<local-path>-Resource-Downloader](https://github.com/patchouliwxy/<local-path>-Resource-Downloader) 从《シャニソン》拆资源：

1. 下载 `<local-path>Downloader-win64.zip`（171.6 MB），解压跑 `<local-path>Downloader.exe`，本地网页 `127.0.0.1:8765`
2. 它把每个剧情 `.acb` 按角色拆成独立音轨，接口是 `POST /api/listen {id}` → 轮询 → `GET /api/listens/{key}/track/{n}`
3. 扫全部 7936 个剧情包，**只有 372 个含凛世**，抓出 **1502 条**她的独立语音（682 MB，约 112 分钟）

关键文件：`shared` 之外，语料在 `<local-path>

## 二、转写（训练需要文本）

| 方式 | 1502 条耗时 |
|---|---|
| faster-whisper（CPU） | 约 3 小时 |
| **transformers + GPU whisper-small** | **约 25 分钟** ✅ |

用 GPU 跑的脚本：`<local-path>
模型下载要走镜像：`HF_ENDPOINT=https://hf-mirror.com` 且 `HF_HUB_DISABLE_XET=1`

## 三、LoRA 微调：真能练出东西

Irodori 是零样本克隆，但包里带完整训练积木（`LatentTextDataset` / `rf.py` 的流匹配工具 / PEFT LoRA / `TrainConfig`），只是**没有训练循环**——得自己写。

自写训练脚本：`<local-path>

```powershell
# 1. 编码 latent（走 codec，1502 条约 4 分钟）
python <local-path>\asr\extract_latents.py

# 2. 建 manifest（text + latent_path + speaker_id）
python <local-path>\train\build_manifest.py   # 或见 docs 里的内联脚本

# 3. 训练
python <local-path>\train\train_lora.py --manifest manifest_full.jsonl \
  --steps 6000 --lr 8e-5 --rank 64 --alpha 128 --out lora-rinze-v3
```

**显存只要 3.23 GB**（rank 64 也一样），8G 卡很宽裕。

### 效果（用三句带原声的台词测基频误差）

| 方案 | 平均绝对基频误差 |
|---|---|
| 零样本（只给参考音频） | 25.0 Hz |
| LoRA v1（412 条 / 1000 步 / rank 32） | 20.9 Hz |
| **LoRA v2（1474 条 / 3000 步 / rank 32）** | **10.7 Hz** |

**数据量翻 3.6 倍，误差砍一半多。** v3（rank 64 / 6000 步）在跑。

评估脚本：`<local-path>\asr\eval_adapter.py`（合成三句 + 测基频 + 打误差）

## 四、训练和聊天抢显存，怎么解

```
训练 3.23 GB + 8B 模型 5.07 GB = 8.3 GB  >  8.15 GB
```

装不下。试过三条路：

| 方案 | 结果 |
|---|---|
| 核显跑模型（内存当显存） | **1 tok/s**，还因为提示词带工具定义（3000 token）而超时回空——不可用 |
| `keep_alive: 60s` | 说话时才占显存，但仍会和训练撞 |
| **`RINZE_ROUTE=cloud`** | ✅ 0.7 秒回话，训练独占显存；**代价是没有工具**（工具只装在本地那条） |

另外加了**本地失败自动转云端**的兜底（`brain.js` 的 `handleLocalAgent` catch 里），以防本地 500。

训练期间用 `RINZE_ROUTE=cloud`，练完改回 `auto`。

## 五、踩到的坑

| 坑 | 说明 |
|---|---|
| **HF 下载要镜像** | 直连 TLS 断；`HF_ENDPOINT=https://hf-mirror.com` + `HF_HUB_DISABLE_XET=1` |
| **Gemini API 地区限制** | 香港/新加坡被拒；日本节点可以，但**还要账号地区匹配** |
| **Gemini 网页版能当 API 用** | 应用窗口（`msedge --app=`）→ 点输入框 → 粘贴 → 回车 → 点回答下的复制按钮 → 读剪贴板。实测可行，但**代理一抖就断** |
| **Antigravity 要设环境变量代理** | `--proxy-server` 只管渲染进程，OAuth 在它主进程里；必须设 `HTTPS_PROXY` 环境变量 |
| **杀 powershell/node 会打断 harness** | 报 `Windows Job runner exited with code 4294967295`，别按名字杀 |

---

# 2026-10-27 凌晨：LoRA 训练的真实结论（重要，推翻前文乐观数字）

## 一、三版都练完了

| 版本 | 数据 | 步数 | rank | 最终 loss |
|---|---|---|---|---|
| v1 | 412 条 | 1000 | 32 | 0.573 |
| v2 | 1474 条 | 3000 | 32 | 0.573 |
| v3 | 1474 条 | 6000 | 64 | **0.440** |

loss 一路在降，看起来很好。**但 loss 降不等于更像。**

## 二、用 20 句重测，结论翻转

之前只用 3 句（那三句恰好是零样本表现差的），得出「误差 25.0 → 10.7」。换成**随机抽 20 句**：

| 方案 | 平均基频误差 | 平均时长误差 |
|---|---|---|
| 零样本（无适配器） | **14.7 Hz** | 0.61 s |
| LoRA v2 | 14.3 Hz | 0.61 s |
| LoRA v3 | 16.7 Hz | 0.61 s |

**LoRA 几乎没有改善，v3 甚至更差。**

- v3 的 loss 更低，是因为 rank 64 + 6000 步在 1474 条单说话人数据上开始**过拟合**
- 时长误差三版完全一样（0.61 s）——说明 duration 那条分支没被 LoRA 影响到

## 三、方法论教训

**小样本评估会骗人。** 三句话的结论和二十句话的结论完全相反。以后测音色：

1. 至少 20 句，随机抽，别挑
2. 别只看 F0——F0 只反映音高，不反映音色。真正该测的是**说话人嵌入余弦相似度**
3. 训练 loss 只能说明模型在拟合训练集，不能说明泛化

评估脚本留在：
- `<local-path>\asr\eval_adapter.py`（三句，快）
- `<local-path>\asr\eval_many.py`（20 句，可信）

## 四、显存实测（比之前记的准）

| 组件 | 实测显存 |
|---|---|
| TTS（Irodori + codec） | **3.5 GB** |
| 8B 聊天模型 | 6.4 GB |

```
3.5 + 6.4 = 9.9 GB  >  8.1 GB    ← 装不下，必然互踢
```

**4B 模型（约 3 GB）能共存**：3.5 + 3.0 = 6.5 GB。这是下一步该试的。

## 五、今晚的系统状态

- 训练已结束，显存释放
- **TTS 在跑**（3.5 GB），她的声音可用，用的是 v2 适配器
- 8B 已卸载，等有人说话时按需加载（会和 TTS 互踢）
- `shared\eye.pause` 保留（眼睛和 TTS 抢显存）
- 电源已恢复：显示器 5 分钟超时
- `keepawake.stop` 已放，正常退出

---

# 2026-10-27 上午：VPN 节点可以编程切换了

## 一、原来的局限

`vpn.js` 只有 start / stop / status，**不能切节点**。之前要换节点只能手动点 Clash 界面，所以 Gemini 一报「地区不支持」就得问你。

## 二、现在能做什么

`clash-node.ps1`（仓库根目录）：

```powershell
pwsh -File clash-node.ps1 groups                  # 列出所有分组和当前节点
pwsh -File clash-node.ps1 show AI                 # 看某组有哪些节点
pwsh -File clash-node.ps1 switch AI "🇺🇸 美国01"   # 切节点
pwsh -File clash-node.ps1 google-sg               # Google/AI 两组一起切新加坡（默认 新加坡01）
```

## 三、两个必须知道的坑

**① 控制器走命名管道，不是 TCP 端口**

配置里 `external-controller: ''`，实际是 `\\.\pipe\verge-mihomo-*`。要用 `NamedPipeClientStream` 手写 HTTP 报文。

**② 配置文件里的管道名是过期的**

```
配置写的： verge-mihomo-sidecar-release-346dd9...
实际跑的： verge-mihomo-production-346dd9...
```

所以脚本改成**从 `\\.\pipe\` 实际列表里自动发现**，不读配置。

## 四、分组结构

Clash 按用途分了组：`AI` / `Google` / `GLOBAL` / `Apple` / `Bilibili` / `Disney` / `GitHub` / `Game` 等，每组可独立选节点。

**规则（2026-10-27 起）**：

| 目标 | 节点 |
|---|---|
| **Google 全部（含 Gemini、Antigravity）** | **🇸🇬 新加坡**（账号地区正在改到新加坡，IP 必须一致） |
| 其他网站 | 任意 |

## 五、实测

新加坡节点下：

```
Gemini API           OK（能列模型）
google.com           204，0.32 秒
gemini.google.com    200，0.62 秒
```

另外发现有个叫「支持AI:新加坡/马来/美国/台湾」的节点，名字很诱人，但**它把 API 域名的 TLS 掐了**（`schannel: failed to receive handshake`），不要用。

## 六、2026-10-27 上午补充：改成 TUN + 全局

用户要求：**Google 相关走新加坡，并且用 TUN 模式 + 全局模式**（不是规则分流）。

### 当前设置（已验证）

```
mode       : global
tun.enable : True
tun.stack  : gVisor
GLOBAL/AI/Google 三组节点 : 🇸🇬 新加坡01
出口 IP    : Singapore 67.159.52.12
```

### 为什么必须 TUN

规则分流只处理走系统代理的程序。**Ollama、Antigravity、各种 Electron 应用会无视系统代理直连**，所以之前：

- `ollama pull` 一直超时（后台服务没代理）
- Antigravity 卡在 `oauth2.googleapis.com` 连接失败

切 TUN 后这些程序自动被接管，不需要再设 `HTTPS_PROXY` 环境变量。

### 验证结果（全部不设代理变量）

```
Gemini API       3/3 OK
google.com       204  0.68s
gemini.google.com 200 0.81s
github           200  0.41s
bilibili         200  0.69s
DNS              google.com -> 198.18.0.26（TUN fake-ip）
```

### 命令行控制

```powershell
# 切全局（配置里不能只切节点，模式也要切）
pwsh -File clash-node.ps1 google-sg     # 三组一起切新加坡
```

模式/TUN 的开关走 mihomo 的 `PATCH /configs`：

```json
{"mode":"global"}
{"tun":{"enable":true,"stack":"gvisor"}}
```

### 持久化：Clash 重启后要重跑一条命令

`verge.yaml` 里的 `enable_tun_mode` 已经从 false 改成 **true**（原文件备份在 `verge.yaml.bak`），所以 **TUN 会开机保持**。

但 **全局模式只存在于运行中的内核里**，Clash Verge 重启后 `config.yaml` 会被重写成 `mode: rule`。

所以重启 Clash 之后跑一次：

```powershell
pwsh -File clash-node.ps1 apply
```

这一条会同时做：`mode=global`、`tun.enable=true`、GLOBAL/Google/AI 三组切新加坡。

验证：

```powershell
pwsh -File clash-node.ps1 groups | Select-String 'GLOBAL|Google|AI '
# 期望三组都是 🇸🇬 新加坡01
```

---

# 2026-10-27 下午：显存预算的实测与优化

## 一、先说一个被我自己弄错的数字

中途我一度以为 TTS 只占 3.5 GB，据此得出「TTS + 4B 能共存」的结论。**是错的。**

错误来源：我在 TTS **刚重启、还没合成**的时候读了一次显存（3526 MB），把那个数当成了稳态。

实际是**懒加载**（`.env` 里 `IRODORI_PRELOAD=false`）：模型在第一次请求时才加载。

```
刚启动            60 MB
第一次合成后    5617 MB   ← 全部在这一刻
之后连续 5 次   5617 → 5617 → 5617   ← 稳定，没有泄漏
```

**教训：显存要跑完真实负载再读，不能用启动后的数。**

## 二、TTS 的 5.6 GB 花在哪

用脚本逐层加载测出来的（`<local-path>\asr\tts_vram_breakdown.py`）：

| 部分 | 参数 | 显存 |
|---|---|---|
| 文本编码器（modernbert-ja-310m） | 314.6M | 600 MB |
| **扩散主干**（真正干活的） | 358.4M | 684 MB |
| 说话人编码器 | 60.5M | 115 MB |
| 时长预测器 | 21.8M | 42 MB |
| 其他权重 | — | 约 1.1 GB |
| CUDA 上下文（固定） | — | 1104 MB |
| 采样激活 | — | 约 1.5 GB |
| DACVAE 编解码器 | 107.4M | 519 MB |

**权重只占 2.5 GB，运行时开销占 3 GB。**

## 三、试过但无效的优化

| 尝试 | 结果 |
|---|---|
| 采样步数 40 → 20 → 12 | **峰值显存完全不变**（都是 5615 MB），只是快一点 |
| `CODEC_PRECISION=fp16` | 直接报错，代码只支持 fp32 / bf16 |
| 编解码器挪 CPU | 省 2.25 GB，但每句慢 5 秒（1.6s → 6.9s） |

**采样步数不影响显存**这点很反直觉，说明激活是随批大小和序列长度走的，不随步数累积。

## 四、最终有效的两个改动

### ① 编解码器 fp32 → bf16（留在 GPU）

```
峰值  5615 → 4073 MB
速度  1.6s → 1.7s（无损失）
```

### ② 聊天模型只放部分层进显存

Ollama 的 `num_gpu` 参数控制放多少层：

| num_gpu | 显存 | 速度 |
|---|---|---|
| 全部（99） | 7731 MB | 96.9 tok/s |
| **28（采用）** | **5919 MB** | **20.8 tok/s** |
| 22 | 5496 MB | 14.5 tok/s |
| 16 | 5056 MB | 10.5 tok/s |

写进 `brain.js` 的 `NUM_GPU`（环境变量 `RINZE_NUM_GPU`，默认 28）。

## 五、优化后的实测

```
全程峰值   6628 / 8151 = 81%     （优化前 97%）
对话       9.2 秒
语音       2.7 秒（合成 6.44 秒音频）
端到端     11.9 秒
```

留出 1.5 GB 余量，脱离蓝屏区间。

## 六、关于「把 TTS 拆到核显」

用户提过这个方向，技术上做不到单进程实现：

- PyTorch 的 `+cu128` 和 `+xpu` 是**互斥的两种构建**，一个进程只能链接一种
- Ollama 也一样，一个模型只能用一块 GPU
- 真要跨设备得开两个进程 + IPC，几百行代码

**最后没走这条路**：bf16 + num_gpu 两个配置级改动就达到了同样的显存目标。

## 七、当前完整配置

```powershell
# brain 启动参数
RINZE_MODEL       = qwen3-vl:4b-instruct-q4_K_M
RINZE_VISION_MODEL= qwen3-vl:4b-instruct-q4_K_M
RINZE_ROUTE       = auto
RINZE_NUM_CTX     = 4096      # 低于 2048 会因工具定义过长而丢失人格
RINZE_KEEP_ALIVE  = 5m
RINZE_NUM_GPU     = 28
```

```ini
# Irodori .env
IRODORI_MODEL_PRECISION=bf16
IRODORI_CODEC_PRECISION=bf16   # 原来是 fp32
IRODORI_CODEC_DEVICE=cuda
```

---

## 附录：电源原始记录（原 docs/power-original.txt）

```text
原始值（2026-10-26 21:25 记录）:
  显示器超时 = 0x12c (300 秒 = 5 分钟)
  睡眠/硬盘 = 未记录（改前没查）
恢复命令:
  powercfg /change monitor-timeout-ac 5
  powercfg /change standby-timeout-ac 30
  powercfg /change disk-timeout-ac 0
```

---

# 2026-10-27 傍晚：重构审查，抓到两个回归

重构本身做得很好，但引入了两个功能回归。记录它们是因为**诊断方法比结论更有价值**。

## 一、重构成果（数字）

| 项 | 前 | 后 |
|---|---|---|
| `brain.js` | 1392 行 | **21 行**（只做装配） |
| 模块 | 单文件 14 个职责 | `config` `router` `text` `upstream` `lib` `server` + `persona/` `tools/` `store/` `brain/` |
| 测试 | 0 | **5 套件 32 例** |
| 死代码 | 桌宠 1396 行 | 已删 |

## 二、回归 1：人格突然消失（严重）

### 现象

问「今天有点累」，她回：

> 听起来你今天确实很累呢。要不要我帮你做点轻松的事？比如读个文件、查个资料……你放松一下，我在这里陪着你 😊

**通用助手腔 + emoji + 分点排版**，完全不是凛世。

### 排查过程

1. 先怀疑路由 → 查 `transcript.jsonl` 的 `via` 字段：**`brain:local`**，不是云端，排除路由
2. 再怀疑人格 prompt 拼装 → 读 `persona/index.js`：`buildSystem` 顶部确实拼了 `persona.md`，没问题
3. **量 prompt 大小** → 找到真因

### 真因

```
persona             1256 字符
长期记忆              259
最近工具内容          1742   ← 重构新增（commit 1fe64c3）
工具与技能            317
环境                  126
工具定义（11 个）     3236
────────────────────────────
合计                6964 字符 ≈ 4353 token
窗口                                 4096 token
```

**超了 257 token。** Ollama 遇到超长 prompt 会**从前面截断**，切掉的正好是 persona.md。

所以表现是：工具还在（模型知道能读日志、找文件），但语气全没了。

### 修法

`store/recent.js`：`TEXT_LIMIT` 800 → **300**，`KEEP` 2 → **1**。

```js
const KEEP = 1
// 这个上限直接决定 prompt 会不会撑爆 4096 上下文。
// 实测 800x2 时总量 4353 token，超出后 persona 被截断、回复变通用助手腔。
const TEXT_LIMIT = 300
```

改完总量约 **3259 token**，留出 800 token 余量。

### 教训

**上下文预算要算，不能拍脑袋。** 这段 prompt 的每一部分都在长，而且长在看不见的地方（最近工具内容）。以后加任何注入内容，都要先量总量。

判断"人格是否还在"的最快方法：发「今天有点累」，正常回「……您累了。……我记着，该添件衣裳了。」，异常回带 emoji 的分点列表。

## 三、回归 2：按空格报「没按成」

### 诊断

看 brain 输出日志：

```
[tool] computer {"action":"key","text":" "}    ← 传的是字面空格
```

模型把空格键传成了 `" "`，而不是键名 `space`。`hands.ps1` 不认识 `" "`，所以失败。

`hands.ps1 -Action key -Text "space"` 单独跑是成功的（`OK key space`），说明底层没问题，是参数约定没对齐。

### 修法

`tools/computer.js` 加归一化：

```js
const KEY_ALIAS = {
  ' ': 'space', '空格': 'space', '回车': 'enter',
  '退出': 'esc', '制表': 'tab', '退格': 'backspace', ...
}
```

同时把工具描述改成：「key 时用英文键名，例如 space / enter / esc / tab / backspace / ctrl+a（不要传字面空格或中文）」。

**两边都改**：归一化兜底，描述减少发生。

### 教训

模型对参数格式的理解依赖 tool description 的措辞。**描述含糊时它会自己发挥**，而发挥出来的形式五花八门。要么把描述写死，要么在代码里兜底——最好两个都做。

## 四、超出范围的变更

重构代理顺手加了三个功能（不在清单里）：

- `find_file` 按文件名搜索
- `read_file` 支持 `.docx` 正文提取
- 「任务模式」：总结/写文书时按字数展开，不再强制一两句

**不是坏事**，但意味着重构和加功能混在一起，回滚粒度变粗。以后让代理干活要明确"只重构，别加功能"。

## 五、验证清单（重构后每次都要跑）

```powershell
# 1. 测试
node --test test/sanitize.test.js test/normalize.test.js test/router.test.js test/tools-args.test.js test/config.test.js

# 2. 服务
curl http://127.0.0.1:11500/health

# 3. 人格（最关键）
#    发「今天有点累」，应是「……您累了」而不是带 emoji 的分点列表

# 4. 工具
#    发「帮我按一下空格键」，应回「……已按。」
```
