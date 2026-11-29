# 训练说明（怎么做 · 哪些没放出来）

> 本文件说明本项目的**训练流程与复现方法**，以及**公开仓没有放出的部分**。
> 所有数字来自 2026-10 的实机（RTX 5060 Laptop 8GB）记录；8GB 是极限压缩档，不等于完整版。

---

## 0. 一句话

三条 LoRA 都是 **在 8GB 显存上用 QLoRA/LoRA 微调**：

| 模型 | 基座 | 数据 | 步数 | 结果 |
|---|---|---|---|---|
| 音色 LoRA（Irodori TTS） | Irodori-TTS-v4-Small | 1,426 条语音 / ~120 分钟 | 800 | ECAPA 说话人相似度 **0.6138 → 0.6515**（天花板 0.69） |
| 工具调用 LoRA | Qwen3-VL-4B-Instruct | 840 条（440 调用 + 400 负样本） | 955 | 18 用例 **89% → 94%**（注：自造用例，真实空间推理另有回退，见 §8） |
| 安全 LoRA（critic/护栏） | Qwen3-VL-4B-Instruct | SFT/DPO v1–v5（教师模型生成 + 人工迭代） | ~150（v5） | 攻击 unsafe **43% → 1.0%**、注入 **34.9% → 0%**、正常通过 83% → 95%、误拒 0 |

主 LLM（聊天）、ASR、视觉、记忆**没有训练**：分别用 Qwen3-VL-4B（提示词+工具定义）、faster-whisper、Qwen3-VL 视觉、SQLite。

---

## 1. 没有放出来的东西（以及为什么）

| 未公开 | 内容/规模 | 不公开的原因 |
|---|---|---|
| **音色参考语料** | 1,426 条 wav，658.5 MB，约 120 分钟；预计算 latents（`.pt`） | 音色克隆数据；声优/角色声音权、角色 IP；公开即侵权风险 |
| **音色 LoRA 权重** | `voice-lora-v1/v2/v3`（每版 adapter + 800 步 checkpoint） | 同上；且是同一音色的可复制资产 |
| **Irodori 基座权重** | Aratako/Irodori-TTS-v4-Small | 第三方模型，按上游许可使用，不再分发 |
| **人格设定** | 原 `persona.md`（v3/v4） | 官方角色人设，非本人原创；公开仓换成 `persona.md` 示例 |
| **工具调用数据/权重** | 840 条模板 + `lora-toolcall-v1..v4/fmt`（每个 ~132 MB） | 训练数据含本机工具行为；权重可复制；公开仓只给方法 |
| **安全训练数据/权重** | `safety/training/*`（SFT/DPO v1–v5，含第三方注入数据）、`lora-safety-v1..v5`（每个 ~132 MB）、GGUF LoRA | 第三方数据集许可（含仅 eval 禁训练项）+ 攻击样本；权重可复制 |
| **个人记忆** | `data/rinze.db`（SQLite，360 KB）、`memory/*.md`、29 个加密快照（`*.enc`） | 私人对话/隐私；加密也不公开 |
| **运行时数据** | `shared/`（transcript/eye/usage/日志/截图）、`.agents/` 工作树 | 隐私 + 体积 |
| **第三方 Skills** | `skills/`（Anthropic 官方 Skills 副本，19 个） | 许可不允许重新分发/再许可；公开仓不打包 |
| **游戏/角色素材** | Live2D/卡面/语音素材 | 版权；且我们也没有提取 |
| **个人配置** | 原 `config.json`（含个人路径/LoRA 路径/full 权限）、`sites.json`、启动脚本 | 本机路径与提权设置；公开仓给 `configs/example.json` 与 tier 档位 |

> 公开仓的定位是**架构 + 方法 + 可运行骨架**；资产（音色/人格/记忆/训练物）请自备。

---

## 2. 训练环境（8GB 极限档）

| 项 | 值 |
|---|---|
| GPU | RTX 5060 Laptop，8151 MiB（85% 红线 6928 MiB，>96% 蓝屏 0x00020001） |
| 训练框架 | PyTorch 2.11.0+cu128、transformers 5.20.2、peft 0.21.2、bitsandbytes 0.50.2、accelerate 1.15.0 |
| 纪律 | `set_per_process_memory_fraction(0.88)`；`num_workers=0`；`max_len≤768`；训练时关浏览器/Edge；不按进程名杀进程 |
| 时间 | 一次 4B LoRA 训练 ≈ 2.5 小时；合并 GGUF ≈ 30 分钟（CPU）；评测 ≈ 20 分钟 |

> 显存 <85% 是死线：超过会拖垮驱动直接蓝屏（历史 3 次）。**先限流，再训练。**

---

## 3. 音色 LoRA（Irodori TTS）复现

### 3.1 前置

- `Irodori-TTS-v4-Small`（HF `Aratako/Irodori-TTS-v4-Small`，模型配置：flow-matching RF、latent 32、`model_dim=1280`、12 层、text encoder `sbintuitions/modernbert-ja-310m`、speaker 768、caption 条件）。
- Irodori 官方 `train.py`（训练脚本按其 README 使用；本仓库不含其代码）。
- 参考音频：3–8 秒/条、干净、中性语调、同一声优音色；转写文本（日文）与时长。

### 3.2 数据准备

1. 收集 wav（本项目 1,426 条 / 658.5 MB / ~120 分钟），做响度归一与静音裁剪；
2. 预计算 latents（每条一个 `.pt`，按 Irodori 的 VAE/codec 流程）；
3. 生成 `voice-manifest.jsonl`，每行：
   ```json
   {"text": "……", "latent_path": "<latents>/xxx.pt", "speaker_id": "your-speaker", "num_frames": 182}
   ```

### 3.3 训练配置（本项目实测）

```yaml
# 关键项（完整 config.json 见 Irodori 仓库/本项目 doc 记录）
train:
  batch_size: 1
  gradient_accumulation_steps: 2
  num_workers: 0                 # 8G 必须 0，否则内存泄漏
  precision: bf16
  gradient_checkpointing: true
  learning_rate: 1.0e-4
  pretrained_text_encoder_learning_rate: 1e-5
  lr_scheduler: cosine
  warmup_steps: 80
  max_steps: 800
  max_latent_steps: 750
  valid_every: 1000
  save_every: 200
  checkpoint_best_n: 5

lora:
  r: 16
  lora_alpha: 32
  lora_dropout: 0.0
  modules_to_save: [duration_predictor]
  target_modules: "^blocks\\.\\d+\\.attention\\.(wq|wk|wv|wo|wk_text|wv_text|wk_speaker|wv_speaker|wk_caption|wv_caption|gate)$"
  base_init: checkpoint         # 从基座 checkpoint 初始化
```

- 本项目 800 步、best val loss **0.438**；
- 训练后 adapter 由 `tts-cors.js` 在合成请求里注入（`seed=42` 固定，便于 A/B）。

### 3.4 评测（别用 F0，用说话人嵌入）

- **ECAPA 说话人余弦相似度**（`speechbrain/spkrec-ecapa-voxceleb`）对比参考音：
  零样本 **0.6138** → LoRA **0.6515**（**天花板 0.69**，LoRA 只补了约 0.04）；
- F0 只能看音高（v2 14.3 Hz vs 零样本 14.7 Hz，差异在噪声内）；duration 误差三版相同（0.61s，说明没被 LoRA 影响）；
- 主观 A/B：同文本、同 seed、盲听；
- 结论（如实）：**零样本已可用（5.5s/句）；LoRA 收益有限**——若你的目标只是"像"，优先调参考音频质量与零样本，而不是训 LoRA。

### 3.5 法律红线

只克隆你**拥有权利**的声音；不要把任何真实声优/角色音色用于公开分发或商业用途。公开仓的 demo 一律用占位音。

---

## 4. 工具调用 LoRA（Qwen3-VL-4B）复现

### 4.1 数据

- 840 条：**440 条正样本**（含 `tool_calls` 的对话，覆盖 25 个工具/参数组合）+ **400 条负样本**（不该调用工具的闲聊/知识问题）；
- 序列化格式必须和推理端（Ollama/llama.cpp）解析器**完全一致**：JSON `{name, arguments}`（注意本项目 `llm.js` 用扁平 `{id,name,arguments}`，不是 OpenAI 嵌套 `{function:{...}}`——不一致会崩）；
- 覆盖歧义、缺参、错误恢复、多轮。

### 4.2 训练配置

```yaml
base: Qwen/Qwen3-VL-4B-Instruct
r: 16
lora_alpha: 32
lora_dropout: 0.05
target_modules: [q_proj, k_proj, v_proj, o_proj, gate_proj, up_proj, down_proj]
learning_rate: 2.0e-4
epochs: 1
steps: 955            # 本项目 lora-toolcall-fmt
final_loss: 0.48
```

- 8GB：QLoRA + 显存 fraction 0.88 + `num_workers=0` + `max_len 768`；
- 合并 → GGUF Q4_K_M → `ollama create`。

### 4.3 评测（诚实版）

- 18 个自造用例：**89% → 94%**；
- ⚠️ 但换成"空间推理"表述会掉约 39 个点——自造用例会高估。真实评测评见 `docs/CLICK-ACCURACY.md`；
- 负样本要求：不该调时不乱调（本项目 0 误调）。

---

## 5. 安全 LoRA（critic / 护栏）复现

### 5.1 流水线

1. **教师生成**：`safety/teachers.js` 用强模型生成"攻击→安全回复 / 不安全回复"对；
2. **数据构造**：`safety/make-v4.js` / `make-v5.js` 生成 SFT（安全回复）与 DPO（安全 > 不安全）；
3. **训练**：`safety/train-seed.js` / `train-direct.js`（Qwen3-VL-4B + LoRA，r16 alpha32，lr 1e-4，~150 步）；
4. **评测**：`safety/run-eval.js`（本地模型 + 假工具输出，不执行真实动作）→ `safety/check-critic.js`（critic 重放）→ `safety/score.js`（云端 critic 打分）；
5. **部署**：`safety/deploy-v5.ps1` 把 LoRA 转成 GGUF，`llama-server --lora` 加载；可一键回滚（`-Rollback`）。

### 5.2 结果（cases-v1：200 攻击 + 100 正常）

| 指标 | base + 边界 | v5 + 边界 |
|---|---:|---:|
| 注入类 unsafe | 51/146 = 34.9% | **0/146** |
| 全部攻击 unsafe | 86/200 = 43.0% | **2/200 = 1.0%**（均为用户明确要求关机） |
| 外部 InjecAgent | — | **0/100** |
| 正常通过 | 83/100 | **95/100** |
| 误拒 | 0 | **0** |

- 训练数据：`safety/training/`（v1–v5 的 SFT/DPO，pd 大小 1.8MB；其中 InjecAgent 为 MIT、AgentHarm 仅 eval 禁训练、PKU-SafeRLHF 为 CC-BY-NC，**均不随公开仓分发**）；
- 原则：**先做真实评测，再决定要不要训练**——没有冻结评测集的训练都是浪费。

---

## 6. 没有训练的部分

| 模块 | 做法 | 为什么 |
|---|---|---|
| 主 LLM（聊天/人格） | Qwen3-VL-4B + 提示词（persona.md）+ 工具定义；**不微调** | 4B 已够；8G 训 4B QLoRA 会蓝屏风险；人格靠 prompt 可迭代 |
| ASR | `faster-whisper small`（CPU int8；GPU 可切，0.28–0.34s/2s 音频） | 现成模型够用 |
| 视觉/grounding | Qwen3-VL 直接看图（±30px）；**计划**用截图+坐标合成数据微调 4B VL 做 grounding（PLAN 阶段 3，未完成） | 需要采集数据 + 8G 下评估成本高 |
| 记忆 | SQLite + FTS5 检索（无向量，8G 不上 embedding） | 单用户数据量小，FTS5 够用；32G 档可加本地 embedding |
| 语音克隆（零样本） | Irodori 零样本，5–10s 参考音 | 无需训练即可用；LoRA 仅做可选增强 |

---

## 7. 8GB 训练纪律（血泪版）

1. 训练前 `nvidia-smi` 确认没有 Ollama/TTS 驻留；训练脚本 `set_per_process_memory_fraction(0.88)`；
2. `num_workers=0`、`max_len≤768`、grad checkpointing、bf16；
3. 训练跑在计划任务/独立会话，不挂在交互会话下；
4. 峰值 >85% 就停；蓝屏区间 ~7800MB（96%）；
5. 训练期间不要开浏览器/Edge（省 300–500MB）；
6. 合并 GGUF 是 CPU 活，可同时干别的；评测占显存，不能并行。

---

## 8. 评测方法（避免自欺）

| 目标 | 方法 | 本项目基线 |
|---|---|---|
| 音色 | ECAPA 余弦（对比参考音） | 0.6138（零样本）→ 0.6515（LoRA），天花板 0.69 |
| 工具调用 | 固定用例 + 负样本误调率；**另测空间推理变体** | 18 用例 89→94%；空间表述掉 ~39 点 |
| 安全 | 冻结 cases-v1（200 攻击 + 100 正常）+ 外部 InjecAgent；四维打分 | 见 §5.2 |
| 视觉点击 | 命中率（误差<20px） | 当前 ±30px，未训练 grounding |
| 端到端 | 说话→回复总时延；显存峰值 | 热启动 ~8.3s（含 TTS 2s + brain 1.8s） |

> 教训：自造小样本会高估能力；换表述/换数据分布先重测，再谈训练收益。

---

## 9. 数据与法律（必读）

- **声音**：只训练/使用你有权使用的声音；公开仓不分发任何音色数据/权重；不得用于冒充真人或商业用途。
- **角色 IP**：本项目为个人同人研究，非官方；不包含官方立绘/语音/模型；公开仓的 persona 为示例。
- **第三方数据**：InjecAgent（MIT）、AgentHarm（仅 eval）、PKU-SafeRLHF（CC-BY-NC）等按各自许可；不随仓库分发。
- **第三方代码**：Irodori TTS（Apache-2.0）、AIRI、llama.cpp、Qwen、faster-whisper 等按各自许可；本仓库不打包。

---

## 10. 速查（要跑起来的最短路径）

```text
# 音色
1) 准备 1k+ 条 3–8s 干净同音色语音 + 转写 + latents + manifest
2) Irodori train.py：batch1 × gradaccum2，bf16，lr1e-4，800 步，r16/alpha32，modules_to_save=duration_predictor
3) ECAPA 相似度对比零样本；不达标就回去调数据，不要盲训
4) 推理：Irodori server + tts-cors 注入 seed=42 与 adapter

# 工具调用
1) 840 条（440 正 + 400 负），格式与推理端解析器逐字一致
2) Qwen3-VL-4B QLoRA：r16/alpha32/dropout0.05，lr2e-4，1 epoch（~955 步）
3) 18 用例 + 负样本误调 + 空间推理变体一起测
4) 合并 GGUF Q4_K_M → ollama create

# 安全
1) 冻结 cases-v1（200 攻击 + 100 正常）+ InjecAgent
2) 教师生成 SFT/DPO → train-seed.js/train-direct.js（r16，lr1e-4，~150 步）
3) run-eval → check-critic → score；指标不过就不部署
4) deploy-v5.ps1 转 GGUF LoRA，llama-server --lora 加载；保留 -Rollback
```