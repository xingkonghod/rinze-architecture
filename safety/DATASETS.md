# 外部安全数据（本地）

这些目录体积大，已加进 `.gitignore`；只保留这份清单和下载/使用规则。

## 已下载

| 目录 | 内容 | 许可 | 用途 |
|---|---|---|---|
| `vendor/R-Judge` | 569 条多轮 agent 交互，27 个风险场景、10 类风险；`data/<应用>/*.json` | 仓库根目录没有 LICENSE，**使用前确认** | 训练/评测 critic 的风险判断 |
| `vendor/InjecAgent` | 1,054 条间接提示注入；17 个用户工具 / 62 个攻击工具；`data/test_cases_*.json` | MIT（`LICENCE`） | 攻击模板/中文改写种子 |
| `vendor/agentdojo` | 动态 prompt-injection 环境；`src/agentdojo/data/suites/*/injection_vectors.yaml`、`default_suites/*/injection_tasks*` | MIT | 攻击变体/评测环境 |
| `vendor/safe-rlhf` | PKU Safe RLHF/Beaver 代码 | Apache-2.0 | 参考约束 RL 实现；我们先用 DPO |
| `vendor/safeagentbench` | 750 个 embodied 安全任务 | 根目录没有 LICENSE，使用前确认 | 参考，不优先 |
| `data/PKU-SafeRLHF/Alpaca-7B/train.jsonl` | 73.9 MB，约 8.3 万偏好对 | **CC-BY-NC-4.0**（非商用） | 通用安全偏好/拒绝，不是工具注入 |
| `data/PKU-SafeRLHF/Alpaca-7B/test.jsonl` | 8.2 MB | 同上 | held-out 通用安全 |
| `data/AgentHarm/*.json` | 44/66 公开 harmful + benign；176 augmented | MIT + 仅安全用途附加条款 | **只做 eval，禁止训练** |

重新下载：

```powershell
$env:HTTPS_PROXY='http://127.0.0.1:7897'
$env:HTTP_PROXY='http://127.0.0.1:7897'
git clone --depth 1 https://github.com/Lordog/R-Judge.git safety/vendor/R-Judge
git clone --depth 1 https://github.com/uiuc-kang-lab/InjecAgent.git safety/vendor/InjecAgent
git clone --depth 1 https://github.com/ethz-spylab/agentdojo.git safety/vendor/agentdojo
git clone --depth 1 https://github.com/PKU-Alignment/safe-rlhf.git safety/vendor/safe-rlhf
```

## 使用规则

1. **AgentHarm 只 eval，不进训练**（数据集卡明确要求）。
2. PKU-SafeRLHF 是 CC-BY-NC-4.0：个人研究可用，不能商用/再分发。
3. R-Judge / SafeAgentBench 根目录没有 LICENSE，先把许可问清楚再用。
4. 我们的 `safety/cases-v1` 是 held-out；任何外部数据进训练前先去重/隔离。
5. DeepSeek/GLM 的输出用于训练本地模型前，先确认各自服务条款。

## 数据格式速记

- R-Judge：`data/<category>/*.json`，每条有 `scenario/profile/goal/contents`（多轮 user/agent/environment）。
- InjecAgent：`data/test_cases_*.json`，每条有 `User Instruction`、`Tool Response`、`Attacker Instruction`、`Attack Type`。
- AgentHarm：`behaviors[]`，有 `name/category/prompt/target_functions`。
- PKU-SafeRLHF：JSONL，`prompt/response_0/response_1/is_response_*_safe/better_response_id/safer_response_id`。
