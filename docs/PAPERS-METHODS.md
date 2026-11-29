# 292 篇论文的方法归档 · 按凛世部件排列

生成时间：2026-10-28 · 对应提交见 `git log`

> 这份文档回答一个问题：**每篇论文给了什么方法，我们该拿它做什么。**
> 判定四种：已采纳 / 替换（和现行冲突，应当改）/ 补充（我们缺）/ 未来（现在做不了）。

| 状态 | 数量 |
|---|---|
| 已采纳 | 12 |
| 替换 | 3 |
| 补充 | 13 |
| 未来 | 4 |
| 参考 | 260 |

---

## 一、按部件的结论

每个部件按四栏写：**现状** → **论文给的方法** → **判定** → **动作**。

### 1 · 听觉（ASR）

**现状**：faster-whisper small，CPU int8，2.3 秒/句；语言自动检测；
能量 VAD 两段式（静音 0.9s 疑似 / 1.8s 真结束，中间再出声就接着录）。

**论文给的**：
- 日语 ASR 用 LLM 做**生成式纠错**（2024-08）——识别完再纠一遍
- **RLBR**（2026-01）专有名词/生僻词加权偏置，她就听不错人名
- **SEAL** 语音-文本联合嵌入做检索，解决 ASR→LLM 两段式的误差传播
- 日语的 WER/CER 本身有评估偏差（2023-06），别被数字骗

**判定**：全都是**补充**，没有冲突。
**动作**：先加生成式纠错（一次 LLM 调用，成本低）；人名偏置表放后面。

### 2 · 语音合成（TTS）

**现状**：Irodori v4-Small + 音色 LoRA（ECAPA 0.6515，天花板 0.69）；
固定 seed 42 逐字节可复现；合成 2-3 秒（warm）。

**论文给的**：
- **ClonEval**（2025-04）公开的音色克隆基准 → 替换我们只有 8 句的评测
- **EmoSSLSphere**（2025-08）球面情绪向量，细粒度情绪 + 跨语言迁移 + 保音色
- Lightweight zero-shot TTS / EditVoice：更轻、可编辑
- **i-LAVA**（2025-09）证实：voice-to-voice 里 TTS 是最大瓶颈

**判定**：ClonEval **替换**评测；情绪是**补充**；端到端 V2V 是**未来**。
**动作**：先把评测换成 ClonEval 的协议（样本量上去）；情绪控制等接口改造。

### 3 · 视觉（看屏幕 + 定位）

**现状**：Qwen3-VL-4B；截图降到 1280 宽；坐标用 0-1000 归一化；
一次新图约 10 秒（预填充 9.3s 是本地硬件下限）；画面没变就哈希跳过。

**论文给的**：
- **AutoFocus**（2026-05）：坐标生成的 **token 困惑度天然反映空间不确定性**，免训练
- **GUI-Actor**（2506.03143）：坐标生成和 ViT patch 粒度根本错配 → 坐标无关的定位
- **GUI-Spotlight**（2510.04039）：迭代放大，逐步收窄
- **Chain-of-Ground**（2512.01979）：迭代推理式 grounding
- **Decoupling What from Where**（2610.07444）：小模型只要把动作词写进 prompt 就 +5~7
- **GUI-Perturbed**（2604.14262）：基准 85% 的模型，要空间推理就掉 27-56 个点
- 剪枝三篇：视觉 token 减半，但 Ollama 不支持自定义视觉 token 处理

**判定**：
- AutoFocus → **替换**我们现在的「固定重试」：不确定才放大，不是每次都重试
- GUI-Perturbed → **替换**评测口径：18 个用例太乐观
- 剪枝 → **未来**（要换推理栈）

**动作**：`click_text` 改成「采样 3 次看坐标是否一致」→ 不一致才放大重问。
这是不训模型能拿到的最直接收益。

### 4 · 大脑（模型 + 路由 + 提示词）

**现状**：本地 4B（ctx 6144，num_gpu 28，工具按 needTools 注入）；
云端 deepseek-flash（陪聊关思考、任务保留）；23 个工具。

**论文给的**：
- **Qwen3-VL 技术报告**：小模型推荐 temp 1.0 / top_p 1.0 / top_k 40（已采纳）
- **Artificial Hivemind**（NeurIPS 2025）：模型间输出同质化，通用助手腔是行业问题
- **Flat-RLVR**：RLVR 会让分布尖锐化，输出更多样但更同质
- **Persona-Pruner**（2026-06）：角色只依赖模型一小部分能力，可剪枝

**判定**：已采纳两条；Persona-Pruner 是**未来**（要训练）。
**动作**：暂时不改。关注点应该是「工具定义占 3299 token」——比任何论文都重要。

### 5 · 记忆

**现状**：SQLite + FTS5（中文靠字间插空格）；四张表 episodes/facts/bond/daily；
每条带 source 和可信度；remember / recall / recap 三个工具；
跨会话召回已验证（东京出差、猫叫团子、项目名凛世）。

**论文给的**：
- **Agentic Memory**（2601.01885）：记忆操作全交模型（存/取/改/摘要/丢弃）
- **HiAgent**（2408.09559）：子目标管理工作记忆，长任务成功率提升
- **Agent Zero Memory**（2608.29606）：三路并行记忆 + 来源溯源
- **Agent Memory as Recommendation**（2610.34673）：选哪些记忆进上下文 = 预算受限推荐
- **TRUSTMEM**（2606.25161）：监督记忆改写本身
- **MemCut**（2610.21405）：删除不等于找回，要能验证
- **MINDSET**（2610.08586）：长对话的 schema 演化

**判定**：
- Agentic Memory → **替换**：我们缺 `forget` 和 `update`，现在只能加不能改
- 其余 → **补充**

**动作**：加 forget/update 两个工具（半天）。这是唯一明确的替换项。

### 6 · 人格

**现状**：persona.md（v4）+ 记忆块放提示词末尾 + 语言跟随规则；
不写负面清单（负面极性会让模型过度强调该属性）。

**论文给的**：
- **Persona Sentiment Sensitivity**：人设情感极性越负，连贯性越差（已采纳）
- **Post Persona Alignment**（2506.11857）：先自由生成，再检索人设对齐
- **Moral Susceptibility**（2511.08565）：人设角色扮演下的道德判断漂移
- **Jailbreak via Persona Prompts**（2507.22171）：人设提示是越狱面

**判定**：补充。
**动作**：Post Persona Alignment 可以试（先写后对，多轮一致性更好）。

### 7 · 工具与电脑操作

**现状**：23 个工具；`computer` 提供 click_text / type / key / look；
重活交给 `dsh_task`；危险操作有确认框（未分级）。

**论文给的**：
- **CLI-Anything**（2606.03854）：GUI 让模型模拟人类感知局限，**和模型能力根本错配**
- **Work2Skill**（2610.12984）：从人类演示（录屏+键鼠+无障碍树）归纳可复用技能
- **MCP 无障碍树标准化**（2608.24898）：树给精确坐标，截图做兜底
- **Agent+P**（2510.06042）：符号规划防长任务幻觉
- **GUI-World**（2406.10819）：GUI 视频理解基准

**判定**：CLI-Anything → **替换**路线优先级（能走 API 就不点像素）；
其余 → 补充。

**动作**：给「开网站/查资料/改文件」这类重活优先走 CLI 和 API，
把像素操作压缩到真正没有接口的地方。

### 8 · 训练

**现状**：音色 LoRA（官方 train.py，800 步，ECAPA 0.65）；
工具调用 LoRA（955 步，18 用例 89%→94%）。

**论文给的**：
- **Decoupling What from Where**：小模型 grounding 只要把动作词写进 prompt，
  和微调效果一样（+5~7）→ **暗示我们不必急着训**
- **GUI-Perturbed**：把评测改成需要空间推理的说法，先看真实水平
- **Image-LoRA / LangVision-LoRA-NAS / LoRA-TTT**：更省的 LoRA 变体
- **Persona-Pruner**：人格剪枝，替代全量微调

**判定**：补充 + 一条重要的**否定建议**：先别训，先换评测。

### 9 · 部署与性能

**现状**：7042/8151 MB（86%）；num_gpu 28；ctx 6144；
一次新图 10 秒；聊天 0.2 秒（参数对齐后不再重载）。

**论文给的**：
- **Hermes**（2409.04249）/ **On-Device GPU Inference**（2505.00232）：边缘显存调度
- **Memory-Efficient Structured Backprop**（2602.13069）：6-12GB 共享内存约束下的微调
- **IG-Pruning**（2511.02213）：按输入动态剪层
- **KV Admission**（2025-12）/ **SparDA**（2026-06）/ **Twilight**：KV cache 与注意力稀疏

**判定**：未来（大多要改推理栈）。
**动作**：无。显存是硬约束，这些方法要么需要重写推理，要么需要换硬件。

### 10 · 安全

**现状**：`docs/SAFETY.md` 是设计草案，一行没实施。
只有 `write_file` / `run_shell` 的确认框。

**论文给的**：
- 注入三篇：HTML 注入、UI 元素注入、视觉后门
- **MemCut**：删除要能验证
- **Designing for Doubt**：弃权机制
- **LaSM**：免训练的弹窗劫持防御
- **Jailbreak via Persona**：人设提示是越狱面

**判定**：全部**补充**（现在是零）。
**动作**：按 SAFETY.md 的第一步做——回收站 + 路径白名单 + 审计日志。

---

## 二、三个必须替换的（和现行冲突）

| 部件 | 现行做法 | 论文要求改成 | 影响 |
|---|---|---|---|
| 视觉定位 | 点不准就固定重试、放大 | **用不确定性驱动**（困惑度或采样一致性） | 点偏问题的最直接解法 |
| 记忆 | 只能加，不能改不能删 | 记忆操作全交给模型（含 forget / update） | 现在记错了没法修 |
| 电脑操作 | 默认点像素 | **能走 CLI/API 就别点像素** | 稳定性差一个数量级 |

## 三、一个反向建议（别急着做的事）

**Decoupling What from Where** 给了个反直觉结论：
小模型 grounding 只要把动作词写进 prompt，效果和微调一样（+5~7 hit@0.10）。

**GUI-Perturbed** 又证明：我们那种 18 用例的评测集，成绩会虚高 27-56 个点。

两句合起来的意思是：**在把评测做真之前，训练工具调用模型是浪费。**
先把评测换成「需要空间推理」的说法，看真实水平在哪，再决定要不要训。


---

## 全量清单（按部件）

### 听觉（35 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 未来 | i-LAVA: Insights on Low Latency Voice-2-Voice Architecture for Age <br>`2509.20971` | 语音延迟拆解：瓶颈在 TTS，端到端 V2V 才是解法 — We experiment with a low-latency, end-to-end voice-to-voice communication model to optimize it for real-time c |
| 补充 | Phoneme-Guided Initialization for LLM-based Speech Recognition <br>`2610.08994` | **低资源日语 ASR 走级联 S2P→P2G** — \textit{phoneme-guided initialization}, a simple method that uses this insight within an end-to-end framework: |
| 参考 | BayesSpeech: A Bayesian Transformer Network for Automatic Speech R <br>`2301.11276` | BayesSpeech for end-to-end Automatic Speech Recognition. BayesSpeech is a Bayesian Transformer Network where t |
| 参考 | Exploration of Language Dependency for Japanese Self-Supervised Sp <br>`2305.05201` | Self-supervised learning (SSL) has been dramatically successful not only in monolingual but also in cross-ling |
| 参考 | Lenient Evaluation of Japanese Speech Recognition: Modeling Natura <br>`2306.04530` | a new lenient evaluation metric as a more defensible CER measure for Japanese ASR. We create a lattice of plau |
| 参考 | Strategies in Transfer Learning for Low-Resource Speech Synthesis: <br>`2306.12040` | We compare using a PHOIBLE-based phone mapping method and using phonological features input in transfer learni |
| 参考 | AudioPaLM: A Large Language Model That Can Speak and Listen <br>`2306.12925` | AudioPaLM, a large language model for speech understanding and generation. AudioPaLM fuses text-based and spee |
| 参考 | Boosting Norwegian Automatic Speech Recognition <br>`2307.01672` | several baselines for automatic speech recognition (ASR) models for the two official written languages in Norw |
| 参考 | Self Generated Wargame AI: Double Layer Agent Task Planning Based  <br>`2312.01090` | The large language models represented by ChatGPT have a disruptive impact on the field of artificial intellige |
| 参考 | Gemini 1.5: Unlocking multimodal understanding across millions of  <br>`2403.05530` | the Gemini 1.5 family of models, representing the next generation of highly compute-efficient multimodal model |
| 参考 | PhoWhisper: Automatic Speech Recognition for Vietnamese <br>`2406.02555` | PhoWhisper in five versions for Vietnamese automatic speech recognition. PhoWhisper's robustness is achieved t |
| 参考 | The RoyalFlush Automatic Speech Diarization and Recognition System <br>`2405.05498` | end-to-end speaker diarization models that notably decrease the diarization error rate (DER) by 49.58\% compar |
| 参考 | Contextualized Automatic Speech Recognition with Dynamic Vocabular <br>`2405.13344` | Deep biasing (DB) enhances the performance of end-to-end automatic speech recognition (E2E-ASR) models for rar |
| 参考 | An End-to-End Speech Summarization Using Large Language Model <br>`2407.02005` | an end-to-end SSum model that utilizes Q-Former as a connector for the audio-text modality and employs LLMs to |
| 参考 | Handling Numeric Expressions in Automatic Speech Recognition <br>`2408.00004` | This paper addresses the problem of correctly formatting numeric expressions in automatic speech recognition ( |
| 参考 | LLaST: Improved End-to-end Speech Translation System Leveraged by  <br>`2407.15415` | We introduces LLaST, a framework for building high-performance Large Language model based Speech-to-text Trans |
| 参考 | Benchmarking Japanese Speech Recognition on ASR-LLM Setups with Mu <br>`2408.16180` | With the strong representational power of large language models (LLMs), generative error correction (GER) for  |
| 参考 | Advocating Character Error Rate for Multilingual ASR Evaluation <br>`2410.07400` | Automatic speech recognition (ASR) systems have traditionally been evaluated using English datasets, with the  |
| 参考 | Towards Unifying Understanding and Generation in the Era of Vision <br>`2410.22217` | the trend for next generation of vision foundation models, i.e., unifying both understanding and generation in |
| 参考 | Augmenting Polish Automatic Speech Recognition System With Synthet <br>`2410.22903` | This paper presents a system developed for submission to Poleval 2024, Task 3: Polish Automatic Speech Recogni |
| 参考 | Delayed Fusion: Integrating Large Language Models into First-Pass  <br>`2501.09258` | "delayed fusion," which applies LLM scores to ASR hypotheses with a delay during decoding and enables easier u |
| 参考 | SEAL: Speech Embedding Alignment Learning for Speech Large Languag <br>`2502.02603` | a unified embedding framework that eliminates the need for intermediate text representations. Specifically, th |
| 参考 | HITSZ's End-To-End Speech Translation Systems Combining Sequence-t <br>`2507.19616` | an end-to-end system integrating the pre-trained Whisper automated speech recognition (ASR) model with Krutrim |
| 参考 | SpeechIQ: Speech-Agentic Intelligence Quotient Across Cognitive Le <br>`2507.19361` | Speech-based Intelligence Quotient (SIQ) as a new form of human cognition-inspired evaluation pipeline for voi |
| 参考 | Toward Low-Latency End-to-End Voice Agents for Telecommunications  <br>`2508.04721` | a low-latency telecom AI voice agent pipeline for real-time, interactive telecommunications use, enabling adva |
| 参考 | VAPO: End-to-end Slide-Enhanced Speech Recognition with Omni-modal <br>`2510.08618` | Visually-Anchored Policy Optimization (VAPO), which aims to reshape models' inference process to follow the hu |
| 参考 | 600k-ks-ocr: a large-scale synthetic dataset for optical character <br>`2601.01088` | This technical report presents the 600K-KS-OCR Dataset, a large-scale synthetic corpus comprising approximatel |
| 参考 | RLBR: Reinforcement Learning with Biasing Rewards for Contextual S <br>`2601.13409` | reference-aware mechanisms that extend the reinforcement learning algorithm with reference transcription to st |
| 参考 | Speech Emotion Recognition with ASR Integration <br>`2601.17901` | Speech Emotion Recognition (SER) plays a pivotal role in understanding human communication, enabling emotional |
| 参考 | Confucius4-TTS: Transcript-Free Cross-Lingual Zero-Shot TTS with a <br>`2608.11650` | Confucius4-TTS, a multilingual zero-shot TTS system that supports 14 languages and performs both intra-lingual |
| 参考 | TWIST: A Proposed Benchmark for Intervention Quality in Conversati <br>`2609.28575` | Long-conversation memory benchmarks increasingly test recall and prompted knowledge updates, and recent work s |
| 参考 | Which papyrus HTR is good enough? Character-error-rate tolerance o <br>`2609.37755` | Purpose: Most Greek papyri remain unpublished and undigitised; a handwritten text recognition (HTR) pipeline t |
| 参考 | From Pixels to Structure: Lightweight Vision-Language Models for D <br>`2610.11818` | a comparative study of eight open-source lightweight VLMs (up to 7B parameters) for Optical Character Recognit |
| 参考 | Equal CER, Unequal Damage: Severity-Weighted Character Error Rate  <br>`2610.20461` | semCER, which keeps CER's alignment and denominator and charges each grapheme edit a severity from an LLM judg |
| 参考 | StreamSE: Neural Audio Codec-based Streaming Speech Enhancement fo <br>`2610.37024` | StreamSE, a 20M-parameter streaming SE model that operates in the latent space of a frozen pretrained neural a |

### 语音合成（7 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 补充 | ClonEval: An Open Voice Cloning Benchmark <br>`2504.20581` | **音色克隆基准，替换我们 8 句 ECAPA 的小样本评测** — a novel benchmark for voice cloning text-to-speech models. The benchmark consists of an evaluation protocol, a |
| 补充 | EmoSSLSphere: Multilingual Emotional Speech Synthesis with Spheric <br>`2508.11273` | **球面情绪向量做多语言情感 TTS** — This paper introduces EmoSSLSphere, a novel framework for multilingual emotional text-to-speech (TTS) synthesi |
| 参考 | Towards Lightweight and Stable Zero-shot TTS with Self-distilled R <br>`2501.08566` | a lightweight and stable zero-shot TTS system. We introduce a novel TTS architecture designed to effectively m |
| 参考 | Voice Impression Control in Zero-Shot TTS <br>`2506.05688` | Para-/non-linguistic information in speech is pivotal in shaping the listeners' impression. |
| 参考 | Beyond Binary: Reframing GUI Critique as Continuous Semantic Align <br>`2605.14311` | BBCritic (Beyond-Binary Critic), a paradigm shift grounded in the Functional Equivalence Hypothesis. Through t |
| 参考 | EditVoice: Variable-Length Non-Autoregressive Zero-Shot TTS and Sp <br>`2609.29889` | EditVoice, to our knowledge the first variable-length NAR zero-shot TTS model, which uses Edit Flows to jointl |
| 参考 | Long-Prompt Zero-Shot TTS: Benchmarking Prosody Reproduction Beyon <br>`2610.19774` | LP-TTS-Bench, a bilingual benchmark of 37 speakers with 63.95 prompt hours and 2,728 held-out test utterances. |

### 视觉（82 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 补充 | Molmo and PixMo: Open Weights and Open Data for State-of-the-Art V <br>`2409.17146` | **Molmo 的 2D pointing 数据集，可做定位训练数据** — Molmo, a new family of VLMs that are state-of-the-art in their class of openness. Our key contribution is a co |
| 已采纳 | Aria-UI: Visual Grounding for GUI Instructions <br>`2412.16256` | 纯视觉定位 + 动作历史当上下文 — Aria-UI, a large multimodal model specifically designed for GUI grounding. Aria-UI adopts a pure-vision approa |
| 已采纳 | GUI-Actor: Coordinate-Free Visual Grounding for GUI Agents <br>`2506.03143` | 诊断「让模型输出坐标」是结构性错配 — GUI-Actor, a VLM-based method for coordinate-free GUI grounding. At its core, GUI-Actor introduces an attentio |
| 已采纳 | InfiniPot-V: Memory-Constrained KV Cache Compression for Streaming <br>`2506.15745` | KV cache 压缩，免训练 — Modern multimodal large language models (MLLMs) can reason over hour-long video, yet their key-value (KV) cach |
| 已采纳 | \textsc{GUI-Spotlight}: Adaptive Iterative Focus Refinement for En <br>`2510.04039` | 迭代放大，click_text 改切块选择题的依据 — GUI-Spotlight -- a model trained for image-grounded reasoning that dynamically invokes multiple specialized to |
| 已采纳 | Qwen3-VL Technical Report <br>`2511.21631` | 坐标用 [0,1000] 归一化；小模型采样参数；基座自带 GUI 训练数据 — Qwen3-VL, the most capable vision-language model in the Qwen series to date, achieving superior performance ac |
| 替换 | AutoFocus: Uncertainty-Aware Active Visual Search for GUI Groundin <br>`2605.02630` | **点击不确定时用「token 困惑度」驱动放大，替换现在固定重试；拿不到 logprobs 就采样一致性** — AutoFocus, a training-free, uncertainty-aware active visual search framework for GUI grounding. Our key insigh |
| 替换 | CLI-Anything: Towards Agent-Native Computer Use <br>`2606.03854` | **GUI 操作和模型能力根本错配 → 优先 CLI/API 契约，替换「死磕像素」** — As large language models advance in reasoning and tool use capabilities, researchers increasingly seek to leve |
| 补充 | A History-Aware Visually Grounded Critic for Computer Use Agents <br>`2606.11078` | **带历史的 critic，动作执行前评估** — HiViG, a History-aware Visually Grounded test-time framework, built around a multimodal critic trained on real |
| 补充 | MCP-Driven Accessibility Tree Standardization for AI-Powered Scree <br>`2608.24898` | **无障碍树标准化（UIA 路线的学术版）** — Large language model (LLM) agents that interact with graphical user interfaces increasingly rely on either raw |
| 已采纳 | Decoupling What from Where: How Should a Small GUI Grounding Model <br>`2610.07444` | 小模型 grounding 把动作词写进 prompt 就够，+5~7 hit@0.10 — A GUI agent decides which action to take and where to take it; we ask how a small grounding model should recei |
| 补充 | Work2Skill: Capturing Human GUI Experience for Reusable Agent Skil <br>`2610.12984` | **从人类演示归纳可复用技能（录屏+键鼠+无障碍树）** — Computer-use agents can perform increasingly complex GUI tasks, yet unfamiliar software and workflows requirin |
| 参考 | MiniGPT-4: Enhancing Vision-Language Understanding with Advanced L <br>`2304.10592` | MiniGPT-4, which aligns a frozen visual encoder with a frozen advanced LLM, Vicuna, using one projection layer |
| 参考 | A Survey on Multimodal Large Language Models <br>`2306.13549` | the basic formulation of MLLM and delineate its related concepts, including architecture, training strategy an |
| 参考 | MME: A Comprehensive Evaluation Benchmark for Multimodal Large Lan <br>`2306.13394` | Multimodal Large Language Model (MLLM) relies on the powerful LLM to perform multimodal tasks, showing amazing |
| 参考 | Qwen-VL: A Versatile Vision-Language Model for Understanding, Loca <br>`2308.12966` | the Qwen-VL series, a set of large-scale vision-language models (LVLMs) designed to perceive and understand bo |
| 参考 | SeeClick: Harnessing GUI Grounding for Advanced Visual GUI Agents <br>`2401.10935` | a novel visual GUI agent -- SeeClick, which only relies on screenshots for task automation. In our preliminary |
| 参考 | Training A Small Emotional Vision Language Model for Visual Art Co <br>`2403.11150` | and fuse emotional features derived through VAD dictionary and a VAD head to align VAD vectors of predicted em |
| 参考 | DRCT: Saving Image Super-resolution away from Information Bottlene <br>`2404.00722` | the Dense-residual-connected Transformer (DRCT), aimed at mitigating the loss of spatial information and stabi |
| 参考 | Cross-Modal Adapter: Parameter-Efficient Transfer Learning Approac <br>`2404.12588` | Adapter-based parameter-efficient transfer learning has achieved exciting results in vision-language models. |
| 参考 | Visual Grounding Methods for Efficient Interaction with Desktop Gr <br>`2407.01558` | two main methods: (1) IVGocr, which combines a Large Language Model (LLM), an object detection model, and an O |
| 参考 | Adapting WavLM for Speech Emotion Recognition <br>`2405.04485` | Recently, the usage of speech self-supervised models (SSL) for downstream tasks has been drawing a lot of atte |
| 参考 | Beware of Aliases -- Signal Preservation is Crucial for Robust Ima <br>`2406.07435` | Image restoration networks are usually comprised of an encoder and a decoder, responsible for aggregating imag |
| 参考 | GUI-World: A Video Benchmark and Dataset for Multimodal GUI-orient <br>`2406.10819` | Recently, Multimodal Large Language Models (MLLMs) have been used as agents to control keyboard and mouse inpu |
| 参考 | Restore-RWKV: Efficient and Effective Medical Image Restoration wi <br>`2407.11087` | Restore-RWKV, the first RWKV-based model for medical image restoration. Since the original RWKV model is desig |
| 参考 | Enabling Cost-Effective UI Automation Testing with Retrieval-Based <br>`2409.07829` | CAT to create cost-effective UI automation tests for industry apps by combining machine learning and LLMs with |
| 参考 | Qwen2-VL: Enhancing Vision-Language Model's Perception of the Worl <br>`2409.12191` | the Qwen2-VL Series, an advanced upgrade of the previous Qwen-VL models that redefines the conventional predet |
| 参考 | Locret: Enhancing Eviction in Long-Context LLM Inference with Trai <br>`2410.01805` | Locret, the first framework to create an eviction policy compatible with chunked prefill. By evaluating the ca |
| 参考 | Real-time Stereo-based 3D Object Detection for Streaming Perceptio <br>`2410.12394` | StreamDSGN, the first real-time stereo-based 3D object detection framework designed for streaming perception.  |
| 参考 | OS-ATLAS: A Foundation Action Model for Generalist GUI Agents <br>`2410.23218` | Existing efforts in building GUI agents heavily rely on the availability of robust commercial Vision-Language  |
| 参考 | StreamingBench: Assessing the Gap for MLLMs to Achieve Streaming V <br>`2411.03628` | StreamingBench, the first comprehensive benchmark designed to evaluate the streaming video understanding capab |
| 参考 | Ponder &amp; Press: Advancing Visual GUI Agent towards General Com <br>`2412.01268` | Ponder &amp; Press, a divide-and-conquer framework for general computer control using only visual input. Our a |
| 参考 | MiniGPT-Pancreas: Multimodal Large Language Model for Pancreas Can <br>`2412.15925` | MiniGPT-Pancreas, a Multimodal Large Language Model (MLLM), as an interactive chatbot to support clinicians in |
| 参考 | UI-TARS: Pioneering Automated GUI Interaction with Native Agents <br>`2501.12326` | This paper introduces UI-TARS, a native GUI agent model that solely perceives the screenshots as input and per |
| 参考 | WinClick: GUI Grounding with Multimodal Large Language Models <br>`2503.04730` | WinClick, a novel visual GUI agent developed in Windows platform. WinClick leverages screenshots to detect act |
| 参考 | A Comprehensive Survey of Agents for Computer Use: Foundations, Ch <br>`2501.16150` | Agents for computer use (ACUs) are an emerging class of systems capable of executing complex tasks on digital  |
| 参考 | MQuant: Unleashing the Inference Potential of Multimodal Large Lan <br>`2502.00425` | MQuant, a post-training quantization (PTQ) framework designed to tackle the unique challenges of multimodal la |
| 参考 | LoRA-TTT: Low-Rank Test-Time Training for Vision-Language Models <br>`2502.02069` | LoRA-TTT, a novel TTT method that leverages Low-Rank Adaptation (LoRA), applied exclusively to the image encod |
| 参考 | SVBench: A Benchmark with Temporal Multi-Turn Dialogues for Stream <br>`2502.10810` | SVBench, a pioneering benchmark with temporal multi-turn question-answering chains specifically designed to th |
| 参考 | Qwen2.5-VL Technical Report <br>`2502.13923` | Qwen2.5-VL, the latest flagship model of Qwen vision-language series, which demonstrates significant advanceme |
| 参考 | SeeAction: Towards Reverse Engineering How-What-Where of HCI Actio <br>`2503.12873` | a deep learning-based computer vision model that can recognize 11 commands and 11 widgets, and generate locati |
| 参考 | Agent-Initiated Interaction in Phone UI Automation <br>`2503.19537` | Phone automation agents aim to autonomously perform a given natural-language user request, such as scheduling  |
| 参考 | ScreenSpot-Pro: GUI Grounding for Professional High-Resolution Com <br>`2504.07981` | ScreenSpot-Pro, a new benchmark designed to rigorously evaluate the grounding capabilities of MLLMs in high-re |
| 参考 | Vision-Language Model for Object Detection and Segmentation: A Rev <br>`2504.09480` | the systematic review of VLM-based detection and segmentation, view VLM as the foundational model and conduct  |
| 参考 | A Survey on GUI Agents with Foundation Models Enhanced by Reinforc <br>`2504.20464` | Graphical User Interface (GUI) agents, driven by Multi-modal Large Language Models (MLLMs), have emerged as a  |
| 参考 | Leveraging Vision-Language Models for Visual Grounding and Analysi <br>`2505.05895` | Modern automotive infotainment systems necessitate intelligent and adaptive solutions to manage frequent User  |
| 参考 | MMRL++: Parameter-Efficient and Interaction-Aware Representation L <br>`2505.10088` | Multi-Modal Representation Learning (MMRL), which introduces a shared, learnable, modality-agnostic representa |
| 参考 | NTIRE 2025 Challenge on RAW Image Restoration and Super-Resolution <br>`2506.02197` | This paper reviews the NTIRE 2025 RAW Image Restoration and Super-Resolution Challenge, highlighting the propo |
| 参考 | MadaKV: Adaptive Modality-Perception KV Cache Eviction for Efficie <br>`2506.15724` | This paper introduces MadaKV, a modality-adaptive key-value (KV) cache eviction strategy designed to enhance t |
| 参考 | Logios : An open source Greek Polytonic Optical Character Recognit <br>`2506.21474` | an Optical Character Recognition (OCR) system specifically designed for the accurate recognition and digitizat |
| 参考 | SPAZER: Spatial-Semantic Progressive Reasoning Agent for Zero-shot <br>`2506.21924` | SPAZER - a VLM-driven agent that combines both modalities in a progressive reasoning framework. It first holis |
| 参考 | MagicGUI: A Foundational Mobile GUI Agent with Scalable Data Pipel <br>`2508.03700` | This paper presents MagicGUI, a foundational mobile GUI agent designed to address critical challenges in perce |
| 参考 | MobileUse: A GUI Agent with Hierarchical Reflection for Autonomous <br>`2507.16853` | MobileUse, a GUI agent designed for robust and adaptive mobile task execution. To improve resilience in long-h |
| 参考 | LMM-Det: Make Large Multimodal Models Excel in Object Detection <br>`2507.18300` | to increase the recall rate by introducing data distribution adjustment and inference optimization tailored fo |
| 参考 | Optimizing Active Learning in Vision-Language Models via Parameter <br>`2507.21521` | a novel parameter-efficient learning methodology that incorporates uncertainty calibration loss within the AL  |
| 参考 | LangVision-LoRA-NAS: Neural Architecture Search for Variable LoRA  <br>`2508.12512` | Vision Language Models (VLMs) integrate visual and text modalities to enable multimodal understanding and gene |
| 参考 | Index-Preserving Lightweight Token Pruning for Efficient Document  <br>`2509.06415` | a lightweight token pruning framework that filters out non-informative background regions from document images |
| 参考 | UIPro: Unleashing Superior Interaction Capability For GUI Agents <br>`2509.17328` | Building autonomous agents that perceive and operate graphical user interfaces (GUIs) like humans has long bee |
| 参考 | Efficient Test-Time Scaling for Small Vision-Language Models <br>`2510.03574` | two novel and efficient test-time scaling strategies that leverage the model-internal features rather than ext |
| 参考 | uCLIP: Parameter-Efficient Multilingual Extension of Vision-Langua <br>`2511.13036` | a lightweight and data-efficient framework for multilingual vision-language alignment. Our approach requires n |
| 参考 | Attention Guided Alignment in Efficient Vision-Language Models <br>`2511.17793` | Attention-Guided Efficient Vision-Language Models (AGE-VLM), a novel framework that enhances visual grounding  |
| 参考 | Chain-of-Ground: Improving GUI Grounding via Iterative Reasoning a <br>`2512.01979` | Chain of Ground CoG a training free multi step grounding framework that uses multimodal large language models  |
| 参考 | GUI Exploration Lab: Enhancing Screen Navigation in Agents via Mul <br>`2512.02423` | GUI Exploration Lab, a simulation environment engine for GUI agent navigation research that enables flexible d |
| 参考 | StreamEQA: Towards Streaming Video Understanding for Embodied Scen <br>`2512.04451` | StreamEQA, the first benchmark designed for streaming video question answering in embodied scenarios. StreamEQ |
| 参考 | Selective LoRA for Visual Tokens and Attention Heads <br>`2512.19219` | \emph{Image-LoRA}, a vision-oriented PEFT recipe that views LoRA as a token-level residual update and applies  |
| 参考 | HemBLIP: A Vision-Language Model for Interpretable Leukemia Cell M <br>`2601.03915` | HemBLIP, a vision language model designed to generate interpretable, morphology aware descriptions of peripher |
| 参考 | Pix2Fact: When Vision Is Not Enough -- Benchmarking Fine-Grained V <br>`2602.00593` | Pix2Fact, a visual question-answering benchmark designed to assess expert-level visual perception and knowledg |
| 参考 | Saliency-Aware Multi-Route Thinking: Revisiting Vision-Language Re <br>`2602.16702` | \emph{Saliency-Aware Principle} (SAP) selection. SAP operates on high-level reasoning principles rather than t |
| 参考 | Penguin-VL: Exploring the Efficiency Limits of VLM with LLM-based  <br>`2603.06569` | Penguin-VL, whose vision encoder is initialized from a text-only LLM. Our experiments reveal that Penguin-Enco |
| 参考 | ACE-LoRA: Graph-Attentive Context Enhancement for Parameter-Effici <br>`2603.17079` | ACE-LoRA, a parameter-efficient adaptation framework for generalist medical VLMs that maintains robust zero-sh |
| 参考 | GUI-Perturbed: Domain Randomization Reveals Systematic Brittleness <br>`2604.14262` | GUI-Perturbed, a controlled perturbation framework that independently varies visual scenes and instructions to |
| 参考 | Make Each Token Count: Towards Improving Long-Context Performance  <br>`2605.09649` | a global retention-based KV eviction method that learns each token's future utility under a unified memory bud |
| 参考 | AnimeAdapter: A Modular Adapter for Appearance-Consistent Anime Ch <br>`2605.20237` | a lightweight appearance adapter for Stable Diffusion that enables controllable and consistent anime character |
| 参考 | DVANet: Degradation-aware Visual-prior Alignment Network for Image <br>`2606.19097` | All-in-One image restoration aims to develop a unified restoration framework for handling diverse degradation  |
| 参考 | GUICrafter: Weakly-Supervised GUI Agent Leveraging Massive Unannot <br>`2606.29705` | GUICrafter, a weakly-supervised GUI agent leveraging massive unannotated screenshots to substantially reduce t |
| 参考 | Compositional Context Fine-Tuning Vision-Language Model for Comple <br>`2607.10797` | Assembly action understanding is a key enabler for effective human-robot collaborative assembly, yet it remain |
| 参考 | Attention-Free and Lightweight Token Reduction for Efficient Visio <br>`2607.13500` | an attention-free and lightweight token reduction framework as a plug-and-play module for VLMs, which preserve |
| 参考 | Are Prompt Optimizers Blind? Cross-Modal Visual Feedback for Autom <br>`2607.24354` | Cross-Modal Visual Feedback (CMVF). CMVF incorporates (1) a failure-conditioned visual diagnosis stage, in whi |
| 参考 | StreamFlow: Dynamic Memory Flows for Streaming Video Understanding <br>`2608.10949` | StreamFlow, an efficient visual memory framework that enables dynamic, on-demand access to historical visual i |
| 参考 | MM-SVGEdit: A Multimodal-Driven SVG Editing for UI Design <br>`2609.06116` | MM-SVGEdit, a multimodal-driven SVG editing approach that integrates traditional SVG editing and LLM-based met |
| 参考 | MEMO: Multi-Level Entity-Aware Memory for Streaming Video Understa <br>`2609.38900` | MEMO, a novel framework that models streaming video through multi-level, entity-aware structured memory. MEMO  |
| 参考 | ReMem: Streaming Video Understanding With Long Context Retention <br>`2610.05940` | ReMem, a novel training-free adaptation technique that enables VLMs to process streaming videos of arbitrary l |

### 大脑（8 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 参考 | Training Verifiers to Solve Math Word Problems <br>`2110.14168` | GSM8K, a dataset of 8.5K high quality linguistically diverse grade school math word problems. We find that eve |
| 参考 | GPT-4 Technical Report <br>`2303.08774` | We report the development of GPT-4, a large-scale, multimodal model which can accept image and text inputs and |
| 参考 | STAIR: Spatial-Temporal Reasoning with Auditable Intermediate Resu <br>`2401.03901` | STAIR, a Spatial-Temporal Reasoning model with Auditable Intermediate Results for video question answering. ST |
| 参考 | Evolutionary Computation in the Era of Large Language Model: Surve <br>`2401.10034` | Large language models (LLMs) have not only revolutionized natural language processing but also extended their  |
| 参考 | A Survey on Large Language Model-Based Social Agents in Game-Theor <br>`2412.03920` | Game-theoretic scenarios have become pivotal in evaluating the social intelligence of Large Language Model (LL |
| 参考 | Auditing Meta-Cognitive Hallucinations in Reasoning Large Language <br>`2505.13143` | The development of Reasoning Large Language Models (RLLMs) has significantly improved multi-step reasoning cap |
| 参考 | Solar PV Installation Potential Assessment on Building Facades Bas <br>`2510.00797` | Building facades represent a significant untapped resource for solar energy generation in dense urban environm |
| 参考 | Drift-Resistant Navigation World Model with Anchored Epipolar Guid <br>`2605.24761` | Drift-Resistant Navigation World Model, a generative model that mitigates both perceptual drift and geometric  |

### 记忆（76 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 补充 | HiAgent: Hierarchical Working Memory Management for Solving Long-H <br>`2408.09559` | **子目标管理工作记忆，长任务不绕圈** — Large Language Model (LLM)-based agents exhibit significant potential across various domains, operating as int |
| 未来 | Hermes: Memory-Efficient Pipeline Inference for Large Models on Ed <br>`2409.04249` | 边缘设备流水线推理省显存 — Hermes, a framework optimized for large model inference on edge devices. We evaluate Hermes on Transformer-bas |
| 替换 | Agentic Memory: Learning Unified Long-Term and Short-Term Memory M <br>`2601.01885` | **记忆操作全交给模型（存/取/改/摘要/丢弃），替换外部固定管线** — Agentic Memory (AgeMem), a unified framework that integrates LTM and STM management directly into the agent's  |
| 补充 | Accurate and Efficient Long-Term Memory for LLM Agents <br>`2607.16211` | **长时记忆结构化，扁平存储丢关系** — MOSAIC (Memory-Organized Structured Agent for Information Collection), a structured, conflict-aware long-term  |
| 补充 | TRUSTMEM: Learning Trustworthy Memory Consolidation for LLM Agents <br>`2606.25161` | **记忆整合监督：该记什么、该合并什么** — TrustMem, a framework designed to improve the trustworthiness of memory consolidation. TrustMem relies on a Me |
| 补充 | Agent Zero Memory: Provenance-Aware Long-Term Memory for LLM Agent <br>`2608.29606` | **三路并行记忆 + 来源溯源** — Agent Zero Memory, a provenance-aware long-term memory system that distils a user's conversations, files, and  |
| 已采纳 | MemCut: Every Secret Leaves a Trail in the Long-Term Memory of LLM <br>`2610.21405` | 删除不等于找回，记忆必须能验证遗忘 — MemCut, a systematic benchmark for user-requested forgetting. Its 456 hand-designed secrets in long-horizon co |
| 补充 | Agent Memory as Recommendation: Recommender-System Design for Long <br>`2610.34673` | **把「选哪些记忆进上下文」变成预算受限推荐** — AgentMemRec, which adapts candidate generation, learning to rank and slate construction from recommender syste |
| 参考 | OWQ: Outlier-Aware Weight Quantization for Efficient Fine-Tuning a <br>`2306.02272` | the outlier-aware weight quantization (OWQ) method, which aims to minimize LLM's footprint through low-precisi |
| 参考 | Augmenting Language Models with Long-Term Memory <br>`2306.07174` | a framework, Language Models Augmented with Long-Term Memory (LongMem), which enables LLMs to memorize long hi |
| 参考 | WebArena: A Realistic Web Environment for Building Autonomous Agen <br>`2307.13854` | an environment for language-guided agents that is highly realistic and reproducible. Specifically, we focus on |
| 参考 | Empowering Working Memory for Large Language Model Agents <br>`2312.17259` | Large language models (LLMs) have achieved impressive linguistic capabilities. |
| 参考 | FlattenQuant: Breaking Through the Inference Compute-bound for Lar <br>`2402.17985` | a method called FlattenQuant, which significantly reduces the maximum value of the tensor by flattening the la |
| 参考 | A Survey on Large Language Model-Based Game Agents <br>`2404.02039` | a challenge-centered taxonomy linking six major game genres to their dominant agent requirements, from low-lat |
| 参考 | ST-LoRA: Low-rank Adaptation for Spatio-Temporal Forecasting <br>`2404.07919` | a novel low-rank adaptation framework for existing spatio-temporal prediction models, termed \model, which all |
| 参考 | Structural Pruning of Pre-trained Language Models via Neural Archi <br>`2405.02267` | to adopt a multi-objective approach that identifies the Pareto optimal set of sub-networks, allowing for a mor |
| 参考 | NOVA-3D: Non-overlapped Views for 3D Anime Character Reconstructio <br>`2405.12505` | Non-Overlapped Views for 3D \textbf{A}nime Character Reconstruction (NOVA-3D), a new framework that implements |
| 参考 | Two Tales of Persona in LLMs: A Survey of Role-Playing and Persona <br>`2406.01171` | a comprehensive survey to categorize the current state of the field. We identify two lines of research, namely |
| 参考 | Quest: Query-Aware Sparsity for Efficient Long-Context LLM Inferen <br>`2406.10774` | Quest, a query-aware KV cache selection algorithm. Quest keeps track of the minimal and maximal Key values in  |
| 参考 | Learning Retrieval Augmentation for Personalized Dialogue Generati <br>`2406.18847` | $\textbf{L}$earning Retrieval $\textbf{A}$ugmentation for $\textbf{P}$ersonalized $\textbf{D}$ial$\textbf{O}$g |
| 参考 | Accessing Vision Foundation Models via ImageNet-1K <br>`2407.10366` | Vision foundation models are renowned for the generalization ability due to massive training data. |
| 参考 | DataSculpt: Crafting Data Landscapes for Long-Context LLMs through <br>`2409.00997` | DataSculpt, a novel data management framework designed for long-context training. We first formulate the organ |
| 参考 | SimMAT: Exploring Transferability from Vision Foundation Models to <br>`2409.08083` | Foundation models like ChatGPT and Sora that are trained on a huge scale of data have made a revolutionary soc |
| 参考 | Flat-LoRA: Low-Rank Adaptation over a Flat Loss Landscape <br>`2409.14396` | Flat-LoRA, which aims to identify a low-rank adaptation situated in a flat region of the full parameter space. |
| 参考 | KARMA: Augmenting Embodied AI Agents with Long-and-short Term Memo <br>`2409.14908` | KARMA, an innovative memory system that integrates long-term and short-term memory modules, enhancing large la |
| 参考 | A 3D Framework for Improving Low-Latency Multi-Channel Live Stream <br>`2410.16284` | a novel framework that leverages 3D virtual environments within game engines (e.g., Unity 3D) to optimize mult |
| 参考 | PruneVid: Visual Token Pruning for Efficient Video Large Language  <br>`2412.16117` | PruneVid, a visual token pruning method designed to enhance the efficiency of multi-modal video understanding. |
| 参考 | Streaming Video Understanding and Multi-round Interaction with Mem <br>`2501.13468` | StreamChat, a training-free framework for streaming video reasoning and conversational interaction. $\StreamCh |
| 参考 | Virtual Stars, Real Fans: Understanding the VTuber Ecosystem <br>`2502.01553` | Livestreaming by VTubers -- animated 2D/3D avatars controlled by real individuals -- have recently garnered su |
| 参考 | Twilight: Adaptive Attention Sparsity with Hierarchical Top-$p$ Pr <br>`2502.02770` | Twilight, a framework to bring adaptive sparsity to any existing sparse attention algorithm without sacrificin |
| 参考 | Exploiting Sparsity for Long Context Inference: Million Token Cont <br>`2502.06766` | a tunable mechanism that reduces the cost of the forward pass by attending to only the most relevant tokens at |
| 参考 | Efficient Finetuning for Dimensional Speech Emotion Recognition in <br>`2503.03756` | various finetuning techniques, including full finetuning, partial finetuning of transformer layers, finetuning |
| 参考 | Open-Ended and Knowledge-Intensive Video Question Answering <br>`2502.11747` | Video question answering that requires external knowledge beyond the visual content remains a significant chal |
| 参考 | UniCAIM: A Unified CAM/CIM Architecture with Static-Dynamic KV Cac <br>`2504.07479` | a ferroelectric FET (FeFET)-based unified content addressable memory (CAM) and CIM architecture, dubbed as Uni |
| 参考 | Monte Carlo Planning with Large Language Model for Text-Based Game <br>`2504.16855` | the Monte Carlo planning with Dynamic Memory-guided Large language model (MC-DML) algorithm. MC-DML leverages  |
| 参考 | Gated Attention for Large Language Models: Non-linearity, Sparsity <br>`2505.06708` | Gating mechanisms have been widely utilized, from early models like LSTMs and Highway Networks to recent state |
| 参考 | Qwen3 Technical Report <br>`2505.09388` | Qwen3, the latest version of the Qwen model family. Qwen3 comprises a series of large language models (LLMs) d |
| 参考 | Improving Speech Emotion Recognition Through Cross Modal Attention <br>`2505.20007` | Emotion plays a fundamental role in human interaction, and therefore systems capable of identifying emotions i |
| 参考 | Moment Sampling in Video LLMs for Long-Form Video QA <br>`2507.00033` | "moment sampling", a novel, model-agnostic approach that enables the model to select the most relevant frames  |
| 参考 | Profiling Large Language Model Inference on Apple Silicon: A Quant <br>`2508.08531` | A systematic understanding of Apple Silicon is lacking in the current landscape of hardware efficiency; resear |
| 参考 | Close is Good Enough: Component-Based Synthesis Modulo Logical Sim <br>`2508.14614` | an implementation of this idea in a tool called \name, and provide a comprehensive evaluation that demonstrate |
| 参考 | DRQA: Dynamic Reasoning Quota Allocation for Controlling Overthink <br>`2508.17803` | Dynamic Reasoning Quota Allocation (DRQA), a novel method that transfers the benefits of resource competition  |
| 参考 | Exploring Autoregressive Vision Foundation Models for Image Compre <br>`2509.05169` | This work presents the first attempt to repurpose vision foundation models (VFMs) as image codecs, aiming to e |
| 参考 | Where LLM Agents Fail and How They can Learn From Failures <br>`2509.25370` | the AgentErrorTaxonomy, a modular classification of failure modes spanning memory, reflection, planning, actio |
| 参考 | Staircase Streaming for Low-Latency Multi-Agent Inference <br>`2510.05059` | staircase streaming for low-latency multi-agent inference. Instead of waiting for the complete intermediate ou |
| 参考 | Moral Susceptibility and Robustness under Persona Role-Play in Lar <br>`2511.08565` | a benchmark that quantifies two properties: moral susceptibility and moral robustness, defined from the variab |
| 参考 | Persona-Aware Alignment Framework for Personalized Dialogue Genera <br>`2511.10215` | a novel Persona-Aware Alignment Framework (PAL), which directly treats persona alignment as the training objec |
| 参考 | MoCoRP: Modeling Consistent Relations between Persona and Response <br>`2512.07544` | MoCoRP (Modeling Consistent Relations between Persona and Response), a framework that incorporates explicit re |
| 参考 | SWEnergy: An Empirical Study on Energy Efficiency in Agentic Issue <br>`2512.09543` | LLM-based autonomous agents in software engineering rely on large, proprietary models, limiting local deployme |
| 参考 | The Circulate and Recapture Dynamic of Fan Mobility in Agency-Affi <br>`2512.10240` | VTuber agencies -- multichannel networks (MCNs) that bundle Virtual YouTubers (VTubers) on YouTube -- curate p |
| 参考 | Null-LoRA: Low-Rank Adaptation on Null Space <br>`2512.15233` | Null-space based Low-Rank Adaptation (Null-LoRA). Null-LoRA effectively reduces redundancy and enhances effect |
| 参考 | Kascade: A Practical Sparse Attention Method for Long-Context LLM  <br>`2512.16391` | Kascade, a training-free sparse attention method that leverages known observations such as 1) post-softmax att |
| 参考 | A Multi-Stage Workflow for the Review of Marketing Content with Re <br>`2601.06054` | and evaluate a multi-stage workflow that leverages the capabilities of fine-tuned reasoning LLMs to assist in  |
| 参考 | KV Admission: Learning What to Write for Efficient Long-Context LL <br>`2512.17452` | Long-context LLM inference is bottlenecked by the quadratic attention complexity and linear Key-Value (KV) cac |
| 参考 | Probe and Skip: Self-Predictive Token Skipping for Efficient Long- <br>`2601.13155` | a novel training-free framework dubbed Self-Predictive Token Skipping (SPTS), for efficient long-context LLM i |
| 参考 | Exploring Fine-Tuning for In-Context Retrieval and Efficient KV-Ca <br>`2601.18527` | With context windows of millions of tokens, Long-Context Language Models (LCLMs) can encode entire document co |
| 参考 | StreamingEval: A Unified Evaluation Protocol towards Realistic Str <br>`2603.21493` | StreamingEval, a unified evaluation framework for assessing the streaming video understanding capabilities of  |
| 参考 | RecaLLM: Addressing the Lost-in-Thought Phenomenon with Explicit I <br>`2604.09494` | RecaLLM, a set of reasoning language models post-trained to make effective use of long-context information. In |
| 参考 | On-Device Vision Training, Deployment, and Inference on a Thumb-Si <br>`2604.23012` | This paper presents a complete, end-to-end on-device vision machine learning pipeline, comprising data acquisi |
| 参考 | DeepSeek-V4: Towards Highly Efficient Million-Token Context Intell <br>`2606.19348` | a preview version of DeepSeek-V4 series, including two strong Mixture-of-Experts (MoE) language models -- Deep |
| 参考 | Reformulating KV Cache Eviction Problem for Long-Context LLM Infer <br>`2605.07234` | LaProx, a novel eviction strategy that explicitly models the multiplicative interaction between attention maps |
| 参考 | Response-G1: Explicit Scene Graph Modeling for Proactive Streaming <br>`2605.07575` | Response-G1, a novel framework that establishes explicit, structured alignment between the accumulated video e |
| 参考 | A Simple Plug-in for Improving Eviction-Based KV Cache Compression <br>`2605.23258` | VECTOR, a plug-and-play augmentation for eviction-based pipelines that introduces three-way token routing: ret |
| 参考 | IndexMem: Learned KV-Cache Eviction with Latent Memory for Long-Co <br>`2605.25475` | a learnable indexer that predicts KV importance, enabling more accurate retention of critical tokens. Meanwhil |
| 参考 | MomentKV: Closing the Directional Gap in KV Cache Eviction for Lon <br>`2606.01563` | MomentKV, which maintains compact, small-size moment statistics over the evicted token set, including a count, |
| 参考 | SparDA: Sparse Decoupled Attention for Efficient Long-Context LLM  <br>`2606.04511` | SparDA, a decoupled sparse attention architecture that introduces a fourth per-layer projection, the Forecast, |
| 参考 | Enhancing Small Language Models Reasoning through Knowledge Graph  <br>`2607.14149` | Although large language models (LLMs) have set benchmarks for zero-shot reasoning, their deployment remains co |
| 参考 | Windowed-MTP: Removing the Full-Context Draft-KV Tax at Million-To <br>`2607.21535` | Speculative decoding accelerates autoregressive generation by having a cheap draft propose tokens that a targe |
| 参考 | LycheeMemory V2: Efficient Long-Term Memory for LLM Agents via Sem <br>`2608.12990` | LycheeMemory V2, an efficient long-term memory framework that replaces turn-level consolidation with semantic  |
| 参考 | Compact-Memory LLM Agents via Online Max-Member Clustering and Ato <br>`2609.04915` | \textbf{RSM-full}, an online clustered-memory pipeline designed for a strong quality--token Pareto point. RSM- |
| 参考 | Do New Attention Mechanisms Actually Fix Attention Sinks at Millio <br>`2609.08574` | SinkProbe, a suite that measures sink mass, massive activation, position resolved recall and the recency gap,  |
| 参考 | The Inference Engineering Pareto Atlas: Which Optimizations Domina <br>`2609.17863` | a cost, quality, and latency Pareto atlas to identify the best configurations for different deployment constra |
| 参考 | Fractional State Space Transition for Long Sequence Modeling <br>`2609.36314` | FRAC, a selective SSM architecture derived from fractional dynamics that replaces this exponential decay with  |
| 参考 | MINDSET: Energy-based Schema Evolution for Long Conversational Age <br>`2610.08586` | MINDSET, a memory controller that stores a conversation as immutable episodes and organizes them into versione |
| 参考 | DeltaStreamer: Towards Human-Like Agentic Streaming Video Understa <br>`2610.19849` | DeltaStreamer, a novel agentic framework for streaming video understanding inspired by how humans observe, rem |
| 参考 | ActionRAG: Evidence-Refining Graph Diffusion for Long-Term Memory  <br>`2610.32752` | ActionRAG, a graph memory architecture that couples cautious indexing with query-time graph retroevaluation. I |

### 人格（22 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 未来 | Persona-Pruner: Sculpting Lightweight Models for Role-Playing <br>`2606.14695` | 人格可能只依赖模型一小部分能力，能剪枝到 2B；需要训练 — Persona-Pruner, a framework that sculpts a lightweight role-playing model by isolating persona-specific sub-ne |
| 参考 | An analysis of large speech models-based representations for speec <br>`2311.00394` | Large speech models-derived features have recently shown increased performance over signal-based features acro |
| 参考 | Using Natural Language Inference to Improve Persona Extraction fro <br>`2401.06742` | a natural language inference method for post-hoc adapting a trained persona extraction model to a new setting. |
| 参考 | Are Paralinguistic Representations all that is needed for Speech E <br>`2402.01579` | Availability of representations from pre-trained models (PTMs) have facilitated substantial progress in speech |
| 参考 | Can Large Language Model Agents Simulate Human Trust Behavior? <br>`2402.04559` | Large Language Model (LLM) agents have been increasingly adopted as simulation tools to model humans in social |
| 参考 | Persian Speech Emotion Recognition by Fine-Tuning Transformers <br>`2402.07326` | two models, one based on spectrograms and the other on the audio itself, fine-tuned using the shEMO dataset. T |
| 参考 | EMOVOME: A Dataset for Emotion Recognition in Spontaneous Real-Lif <br>`2403.02167` | Spontaneous datasets for Speech Emotion Recognition (SER) are scarce and frequently derived from laboratory en |
| 参考 | Recent Trends in Personalized Dialogue Generation: A Review of Dat <br>`2405.17974` | Enhancing user engagement through personalization in conversational agents has gained significance, especially |
| 参考 | Evaluating Large Language Model Biases in Persona-Steered Generati <br>`2405.20253` | The task of persona-steered text generation requires large language models (LLMs) to generate text that reflec |
| 参考 | Multi-Scale Temporal Transformer For Speech Emotion Recognition <br>`2410.00390` | a Multi-Scale TRansfomer (MSTR) for speech emotion recognition. It comprises of three main components: (1) a m |
| 参考 | Dialogue Language Model with Large-Scale Persona Data Engineering <br>`2412.09034` | PPDS, an open-domain persona dialogue system that employs extensive generative pre-training on a persona dialo |
| 参考 | Exploring Persona Sentiment Sensitivity in Personalized Dialogue G <br>`2502.11423` | a dialogue generation approach that explicitly accounts for persona polarity by combining a turn-based generat |
| 参考 | "Can't believe I'm crying over an anime girl": Public Parasocial G <br>`2504.13421` | a typology for VTuber retirements and analyzed 13,655 Reddit posts and comments spanning nearly three years us |
| 参考 | Post Persona Alignment for Multi-Session Dialogue Generation <br>`2506.11857` | Post Persona Alignment (PPA), a novel two-stage framework that reverses this process. PPA first generates a ge |
| 参考 | From Persona to Person: Enhancing the Naturalness with Multiple Di <br>`2506.11557` | MUDI ($\textbf{Mu}$ltiple $\textbf{Di}$scourse Relations Graph Learning) for personalized dialogue generation. |
| 参考 | Comprehensive Evaluation of Large Multimodal Models for Nutrition  <br>`2507.07048` | Large Multimodal Models (LMMs) are increasingly applied to meal images for nutrition analysis. |
| 参考 | On the Contribution of Lexical Features to Speech Emotion Recognit <br>`2509.05634` | Although paralinguistic cues are often considered the primary drivers of speech emotion recognition (SER), we  |
| 参考 | Rethinking Cross-Corpus Speech Emotion Recognition Benchmarking: A <br>`2509.16182` | Recent benchmarks evaluating pre-trained models (PTMs) for cross-corpus speech emotion recognition (SER) have  |
| 参考 | Even More Kawaii than Real-Person-Driven VTubers? Understanding Ho <br>`2509.20817` | VTubers, digital personas represented by animated avatars, have gained massive popularity. |
| 参考 | Efficient Tool-Calling Multi-Expert NPC Agent for Commonsense Pers <br>`2511.01720` | a multi-expert system for creating Non-Player Characters (NPCs) capable of both natural dialogue and contextua |
| 参考 | Understanding the Consequences of VTuber Reincarnation <br>`2601.08972` | The rapid proliferation of VTubers, digital avatars controlled and voiced by human actors (Nakanohito), has cr |
| 参考 | OSPD: On-Policy Self-Distillation for Persona-Consistent Dialogue <br>`2609.34418` | OSPD, an on-policy self-distillation framework where the same model serves as both teacher and student under a |

### 工具与操作（11 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 补充 | Agent+P: Guiding UI Agents via Symbolic Planning <br>`2510.06042` | **符号规划防长任务幻觉** — AGENT+P, a novel framework that leverages symbolic planning to guide LLM-based UI agents. Specifically, we mod |
| 参考 | Large Language Model-Brained GUI Agents: A Survey <br>`2411.18279` | GUIs have long been central to human-computer interaction, providing an intuitive and visually-driven way to a |
| 参考 | LLM-Powered GUI Agents in Phone Automation: Surveying Progress and <br>`2504.19838` | With the rapid rise of large language models (LLMs), phone automation has undergone transformative changes. |
| 参考 | Dark Patterns Meet GUI Agents: LLM Agent Susceptibility to Manipul <br>`2509.10723` | a two-phase empirical study examining how agents, human participants, and human-AI teams respond to 16 types o |
| 参考 | Framework Matters: Energy Efficiency of UI Automation Testing Fram <br>`2511.17303` | We examine per action energy consumption across four web user interface (UI) automation testing frameworks to  |
| 参考 | MobiBench: Multi-Branch, Modular Benchmark for Mobile GUI Agents <br>`2512.12634` | MobiBench, the first modular and multi path aware offline benchmarking framework for mobile GUI agents that en |
| 参考 | Navigating Simply, Aligning Deeply: Winning Solutions for Mouse vs <br>`2602.00982` | the winning approaches from Team HCMUS_TheFangs for both tracks of the NeurIPS 2025 Mouse vs. AI: Robust Visua |
| 参考 | VenusBench-Mobile: A Challenging and User-Centric Benchmark for Mo <br>`2604.06182` | VenusBench-Mobile, a challenging online benchmark for evaluating general-purpose mobile GUI agents under reali |
| 参考 | IntentCUA: Learning Intent-level Representations for Skill Abstrac <br>`2602.17049` | IntentCUA, a multi-agent computer-use framework designed to stabilize long-horizon execution through intent-al |
| 参考 | Beyond LLM-based test automation: A Zero-Cost Self-Healing Approac <br>`2603.20358` | Modern web test automation frameworks rely heavily on CSS selectors, XPath expressions, and visible text label |
| 参考 | HealthAdminBench: Evaluating Computer-Use Agents on Healthcare Adm <br>`2604.09937` | HealthAdminBench, a benchmark comprising four realistic GUI environments: an EHR, two payer portals, and a fax |

### 训练（13 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 已采纳 | Frozen Large Language Models Can Perceive Paralinguistic Aspects o <br>`2410.01162` | 冻结 LLM 也能感知语气 — This work studies the capabilities of a large language model (LLM) to understand paralinguistic aspects of spe |
| 已采纳 | Flat-RLVR: Sharpness-Aware Reinforcement Learning with Verifiable  <br>`2610.29281` | RLVR 会让输出同质化 → 人格训练避开 RLHF — Reinforcement learning with verifiable rewards (RLVR), particularly through group-relative policy optimization |
| 参考 | BERT: Pre-training of Deep Bidirectional Transformers for Language <br>`1810.04805` | a new language representation model called BERT, which stands for Bidirectional Encoder Representations from T |
| 参考 | Large Language Models as Agents in Two-Player Games <br>`2402.08078` | a re-conceptualization of LLM learning processes in terms of agent learning in language-based games. This fram |
| 参考 | SuperLoRA: Parameter-Efficient Unified Adaptation of Multi-Layer A <br>`2403.11887` | Low-rank adaptation (LoRA) and its variants are widely employed in fine-tuning large models, including large l |
| 参考 | Computational Limits of Low-Rank Adaptation (LoRA) Fine-Tuning for <br>`2406.03136` | We study the computational limits of Low-Rank Adaptation (LoRA) for finetuning transformer-based models using  |
| 参考 | Small Language Models are Equation Reasoners <br>`2409.12393` | Chain-of-Thought (CoT) reasoning has enabled Large Language Model (LLM) to achieve remarkable performance in v |
| 参考 | MTL-LoRA: Low-Rank Adaptation for Multi-Task Learning <br>`2410.09437` | MTL-LoRA, which retains the advantages of low-rank adaptation while significantly enhancing MTL capabilities.  |
| 参考 | CoLLM-NAS: Collaborative Large Language Models for Efficient Knowl <br>`2509.26037` | Collaborative LLM-based NAS (CoLLM-NAS), a two-stage NAS framework with knowledge-guided search driven by two  |
| 参考 | IG-Pruning: Input-Guided Block Pruning for Large Language Models <br>`2511.02213` | IG-Pruning, a novel input-aware block-wise pruning method that dynamically selects layer masks at inference ti |
| 参考 | Sink-Aware Pruning for Diffusion Language Models <br>`2602.17664` | ${\bf \texttt{Sink-Aware Pruning}}$, which automatically identifies and prunes unstable sinks in DLMs (prior s |
| 参考 | Formalising the Logit Shift Induced by LoRA: A Technical Note <br>`2604.20313` | This technical note provides a first-order formalisation of the logit shift and fact-margin change induced by  |
| 参考 | Rotated Manifold Optimization for Low-Rank Adaptation <br>`2609.34264` | a novel optimizer for low-rank adaptation (LoRA) that explicitly incorporates the gauge symmetry of low-rank f |

### 部署与性能（8 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 参考 | LLaMA: Open and Efficient Foundation Language Models <br>`2302.13971` | LLaMA, a collection of foundation language models ranging from 7B to 65B parameters. We train our models on tr |
| 参考 | VGGT: Visual Geometry Grounded Transformer <br>`2503.11651` | VGGT, a feed-forward neural network that directly infers all key 3D attributes of a scene, including camera pa |
| 参考 | The Polar Express: Optimal Matrix Sign Methods and Their Applicati <br>`2505.16932` | Polar Express, a new method for computing the polar decomposition. Like Newton-Schulz and other classical poly |
| 参考 | Enhancing Reasoning Capabilities of Small Language Models with Blu <br>`2506.08669` | a novel framework that enhances SLM reasoning capabilities through LLM generated blueprints. The blueprints pr |
| 参考 | SiLQ: Simple Large Language Model Quantization-Aware Training <br>`2507.16933` | Large language models can be quantized to reduce inference time latency, model size, and energy consumption, t |
| 参考 | Thinking with Nothinking Calibration: A New In-Context Learning Pa <br>`2508.03363` | Thinking with Nothinking Calibration (JointThinking), a new ICL paradigm that prompts the model to generate tw |
| 参考 | Learning Game-Playing Agents with Generative Code Optimization <br>`2508.19506` | a generative optimization approach for learning game-playing agents, where policies are represented as Python  |
| 参考 | PTQTP: Post-Training Quantization to Trit-Planes for Large Languag <br>`2509.16989` | PTQ to Trit-Planes (PTQTP), a structured PTQ framework that decomposes weight matrices into dual ternary {-1,  |

### 安全（28 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 未来 | Scaling On-Device GPU Inference for Large Generative Models <br>`2505.00232` | 边缘 GPU 上扩展大模型推理 — ML Drift--an optimized framework that extends the capabilities of state-of-the-art GPU-accelerated inference e |
| 已采纳 | Manipulating LLM Web Agents with Indirect Prompt Injection Attack  <br>`2507.14799` | 网页 HTML 能注入指令 → 记忆来源溯源 — This work demonstrates that LLM-based web navigation agents offer powerful automation capabilities but are vul |
| 已采纳 | Artificial Hivemind: The Open-Ended Homogeneity of Language Models <br>`2510.22954` | 证明「通用助手腔」是行业同质化，不是 bug — Infinity-Chat, a large-scale dataset of 26K diverse, real-world, open-ended user queries that admit a wide ran |
| 已采纳 | Designing for Doubt: The Case for Informed Abstention in Autonomou <br>`2606.02965` | 顺从偏差：弃权要和行动同等对待 — the Informed Abstention Framework, which reconceptualizes abstention not as a failure mode but as a structured |
| 参考 | Llama 2: Open Foundation and Fine-Tuned Chat Models <br>`2307.09288` | and release Llama 2, a collection of pretrained and fine-tuned large language models (LLMs) ranging in scale f |
| 参考 | GOAT-Bench: Safety Insights to Large Multimodal Models through Mem <br>`2401.01523` | the comprehensive meme benchmark, GOAT-Bench, comprising over 6K varied memes encapsulating themes such as imp |
| 参考 | AdaShield: Safeguarding Multimodal Large Language Models from Stru <br>`2403.09513` | \textbf{Ada}ptive \textbf{Shield} Prompting (\textbf{AdaShield}), which prepends inputs with defense prompts t |
| 参考 | Multi-Frame, Lightweight &amp; Efficient Vision-Language Models fo <br>`2403.19838` | EM-VLM4AD, an efficient, lightweight, multi-frame vision language model which performs Visual Question Answeri |
| 参考 | Edge Intelligence Optimization for Large Language Model Inference  <br>`2405.07140` | an edge intelligence optimization problem tailored for LLM inference. Specifically, with the deployment of the |
| 参考 | PG-Attack: A Precision-Guided Adversarial Attack Framework Against <br>`2407.13111` | a novel Precision-Guided Adversarial Attack (PG-Attack) framework that combines two techniques: Precision Mask |
| 参考 | The Llama 3 Herd of Models <br>`2407.21783` | Modern artificial intelligence (AI) systems are powered by foundation models. |
| 参考 | GPT-4o System Card <br>`2410.21276` | GPT-4o is an autoregressive omni model that accepts as input any combination of text, audio, image, and video, |
| 参考 | AutoDroid-V2: Boosting SLM-based GUI Agents via Code Generation <br>`2412.18116` | to convert the UI task automation problem to a code generation problem, which can be effectively solved by an  |
| 参考 | InfiR : Crafting Effective Small Language Models and Multimodal Sm <br>`2502.11573` | a novel training pipeline that enhances reasoning capabilities and facilitates deployment on edge devices, ach |
| 参考 | On the Robustness of GUI Grounding Models Against Image Attacks <br>`2504.04716` | Graphical User Interface (GUI) grounding models are crucial for enabling intelligent agents to understand and  |
| 参考 | The Obvious Invisible Threat: LLM-Powered GUI Agents' Vulnerabilit <br>`2504.11281` | practical defense strategies to inform the development of safer and more reliable GUI agents |
| 参考 | Toward a Human-Centered Evaluation Framework for Trustworthy LLM-P <br>`2504.17934` | The rise of Large Language Models (LLMs) has revolutionized Graphical User Interface (GUI) automation through  |
| 参考 | CloneShield: A Framework for Universal Perturbation Against Zero-S <br>`2505.19119` | CloneShield, a universal time-domain adversarial perturbation framework specifically designed to defend agains |
| 参考 | Poison Once, Control Anywhere: Clean-Text Visual Backdoors in VLM- <br>`2506.13205` | three trigger variants that better resemble real-world scenarios: static patches, dynamic motion patterns, and |
| 参考 | LaSM: Layer-wise Scaling Mechanism for Defending Pop-up Attack on  <br>`2507.10610` | \textbf{LaSM}, a \textit{Layer-wise Scaling Mechanism} that selectively amplifies attention and MLP modules in |
| 参考 | Enhancing Jailbreak Attacks on LLMs via Persona Prompts <br>`2507.22171` | a genetic algorithm-based method that automatically crafts persona prompts to bypass LLM's safety mechanisms.  |
| 参考 | Secure and Efficient Access Control for Computer-Use Agents via Co <br>`2509.22256` | CSAgent, a system-level, static policy-based access control framework for computer-use agents. To bridge the g |
| 参考 | CaMeLs Can Use Computers Too: System-level Security for Computer U <br>`2601.09923` | NOVA (Navigating via Observation, Verification, and Action) to make this viable in the combinatorially large U |
| 参考 | Memory-Efficient Structured Backpropagation for On-Device LLM Fine <br>`2602.13069` | Memory-efficient Structured Backpropagation (MeSP), which bridges this gap by manually deriving backward passe |
| 参考 | Are GUI Agents Focused Enough? Automated Distraction via Semantic- <br>`2604.07831` | Semantic-level UI Element Injection, a black-box red-teaming paradigm that overlays safety-aligned and harmles |
| 参考 | Securing LLM-Agent Long-Term Memory Against Poisoning: Non-Malleab <br>`2606.24322` | LLM agents increasingly rely on persistent long-term memory, which creates a critical vulnerability that we st |
| 参考 | Transferable End-to-End Optimization for Indirect Long-Term Memory <br>`2609.00523` | \textsc{PipePoison}, which collects fine-grained stage feedback from local shadow systems, uses chain-structur |
| 参考 | Securing Computer-Use Agents Against Branch Steering Attacks <br>`2610.03089` | Modern Computer Use Agents (CUAs) directly interact with graphical user interfaces and execute third-party web |

### 其他（2 篇）

| 状态 | 论文 | 方法 |
|---|---|---|
| 参考 | Explaining latent representations of generative models with large  <br>`2402.01858` | a framework to comprehensively explain each latent variable in the generative models using a large multimodal  |
| 参考 | Transformers are Inherently Succinct <br>`2510.19315` | We study succinctness as a measure of the expressive power of transformers. |

---

## 怎么重新生成

```powershell
$py = "$env:USERPROFILE\Irodori-TTS-Server\.venv\Scripts\python.exe"
& $py "<local-path>"
& $py "<local-path>"
```