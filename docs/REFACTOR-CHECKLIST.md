# 重构清单

## 重构完成（2026-10-27，分支 refactor）

- 提交链：`547b949` 死代码 → `0202ae3` 配置 → `38b6811` 测试 → `9d22d6e` 文档 → `30eed06` tools/ → `b11cc1b` brain 拆分 → `9f792f1` 去重
- `brain.js` 18 行（只做装配）；业务在 `brain/index.js`、`tools/`、`persona/`、`upstream.js`、`server.js`
- 5 个测试套件 27 例全过；17 个工具；5 个产品文档
- 与清单的偏差：
  - 旧 Electron 浏览器 `browser.js`、`vpn.js` 已随桌宠退役删除（活的浏览器在 `tools/browser.js`，Clash 用 `clash-node.ps1` 手动切）
  - `screen.ps1` 保留：`hands.js` 靠它测屏（DPI 必需），不能并进 `capture.ps1`
  - `status.ps1` 保留：状态总览，不是截图工具

生成：2026-10-27 14:00
依据：`<local-path> 实测行数（非估算）

---

## 零、当前规模

```
运行时代码     约 4400 行（含已死的桌宠）
文档           约 1200 行（7 个文件，内容重叠）
脚本           30+ 个，混放根目录
测试           1 个（selftest.ps1，92 行，12 项检查）
配置           分散在 4 个地方
```

---

## 一、死代码（可直接删，零风险）

桌宠 2026-10-26 退役，代码未清。

| 文件 | 行数 | 说明 |
|---|---|---|
| `main.js` | 846 | Electron 主进程 |
| `renderer.js` | 242 | 桌宠渲染层 |
| `preload.js` | 51 | 渲染桥接 |
| `mood.js` | 65 | 情绪表情映射 |
| `hair.js` | 23 | 发型切换 |
| `v2-交接单.md` | 100 | 旧交接文档 |
| `docs\HANDOFF-v2.3.md` | 69 | 旧交接文档 |

**合计 1396 行。** 删 `main.js` 等时同步改 `package.json`（去掉 `main`/`start`），否则 `npm start` 失效；`brain.js` 已确认无引用（grep 零命中）。

删除前确认：

```powershell
# 1. 没有进程在用它
Get-Process electron -ErrorAction SilentlyContinue

# 2. brain.js 没有 require 它
Select-String -Path brain.js -Pattern 'main\.js|renderer\.js|mood\.js|hair\.js'
```

**预期：都在 `DROP_TOOLS` 或注释里，没有真实引用。**

---

## 二、职责重复（合并，中等风险）

| 重复项 | A | B | 建议 |
|---|---|---|---|
| 浏览器 | `browser.js` 578 行 | `brain.js` L307-430 | 保留 browser.js，brain 只做薄调用 |
| 工具定义 | `tools.js` 688 行 | `brain.js` L86-104 | 统一到 `tools/` 目录，brain 只 import |
| 键鼠 | `hands.js` 99 行 | `hands.ps1` 242 行 | 保留 ps1（底层），js 只做参数归一化 |
| Clash 控制 | `vpn.js` 214 行（只能开关） | `clash-node.ps1` 174 行（能切节点） | **合并到 clash-node.ps1**，vpn.js 退役 |
| 截图 | `capture.ps1` 71 / `screen.ps1` / `status.ps1` 85 | — | 合并成一个 `capture.ps1` 带模式参数 |

---

## 三、brain.js 拆分（核心，高风险）

现状：1392 行，14 个职责。

| 行段 | 职责 | 目标文件 |
|---|---|---|
| L65-85 | 云端配置读取 | `config.js` |
| L86-104 | 工具定义 | `tools/index.js` |
| L105-306 | 电脑操作 | `tools/computer.js` |
| L307-429 | 浏览器 | `tools/browser.js` |
| L430-589 | DSH 委派 | `tools/dsh.js` |
| L590-1012 | 代码执行 | `tools/code.js` |
| L1013-1038 | 时间感 | `persona/time.js` |
| L1039-1078 | 人格 | `persona/index.js` |
| L1079-1196 | 路由 | `router.js` |
| L1197-1221 | 记录 | `store/transcript.js` |
| L1222-1243 | 后端调用 | `upstream.js` |
| L1244-1375 | 主处理 | `brain/index.js` |
| L1376-1450 | HTTP 服务 | `server.js` |
| L1452+ | 训练数据导出 | `scripts/dump-tools.js` |

拆分顺序（每步都可独立验证）：

1. 先抽 `config.js`（最小；改完先 `node --check`。selftest 修复前不要直接跑——它硬编码 8B，需改成从 config 读）
2. 再抽 `tools/`（工具定义 + 实现）
3. 再抽 `persona/` + `router.js`
4. 最后拆 `server.js` 和 `brain/index.js`

**每步之后必须验证这 5 项**（代理只做静态检查 + 隔离实例，另开端口；重启现有服务由用户来做）：

```
1. brain 启动无报错（隔离实例）
2. /health 返回 ok
3. 发一条中文消息，后端=local，回复符合凛世语气（发「今天有点累」应回「……您今天辛苦了」这类）
4. 让她调一个工具（比如读文件）
5. TTS 能出声
```

---

## 四、配置统一（低风险，收益高）

现状分散：

| 位置 | 内容 |
|---|---|
| 环境变量 | `RINZE_MODEL` `RINZE_VISION_MODEL` `RINZE_ROUTE` `RINZE_NUM_CTX` `RINZE_NUM_GPU` `RINZE_KEEP_ALIVE` `RINZE_OLLAMA` `RINZE_VISION_HOST` |
| `.env`（Irodori） | 20+ 项 |
| `sites.json` | 22 个站点 |
| 硬编码 | 端口、超时、路径 |

**目标**：`config.json` 一份，环境变量只做覆盖。

```json
{
  "brain": { "port": 11500, "route": "auto" },
  "local": {
    "model": "qwen3-vl:4b-instruct-q4_K_M",
    "numCtx": 4096,
    "numGpu": 28,
    "keepAlive": "5m"
  },
  "cloud": { "model": "deepseek-v4-pro" },
  "tts": { "base": "http://127.0.0.1:8089/v1", "voice": "rinze" }
}
```

**注意**：`numCtx` 不能低于 4096——2048 时工具定义（约 2400 token）会把人格挤掉，实测过。

---

## 五、测试缺口（高价值）

现在只有 `selftest.ps1` 的 12 项冒烟检查，**brain.js 零单元测试**。

优先补这 5 个（覆盖最容易坏的地方）：

| 测试 | 断言 |
|---|---|
| `sanitize.test.js` | 去掉 `<set_mood>`、`<tool_call>`、`——凛世` 结尾 |
| `normalize.test.js` | AIRI 的数组 content 能转成字符串；`[Context]` 被剥掉 |
| `router.test.js` | 短闲聊→local，长文/技术→cloud，带图→local |
| `tools-args.test.js` | 17 个工具的 schema 和实际 handler 参数名一致 |
| `config.test.js` | 缺省值正确；环境变量能覆盖 |

**第 4 个最重要**——它是唯一能自动发现"schema 和实现漂移"的办法，而漂移会让模型调错参数。

---

## 六、文档合并（低风险）

现状 7 个文件，约 1200 行，内容重叠。

| 现状 | 处置 |
|---|---|
| `docs\HISTORY.md`（原 NEXT.md，流水账） | ✅ 已改名归档；结论在 `ARCHITECTURE.md` |
| `docs\ARCHITECTURE.md`（原 SYSTEM.md） | ✅ 已改名；顶部注明「目标架构，非现状」 |
| `docs\PLAN.md` 119 行 | 保留，验收后归档 |
| `README.md` 155 行 | 保留，应当是唯一入口 |
| `AGENTS.md` 36 行 | 保留（给代理看的操作约定） |
| `v2-交接单.md` 100 行 | **删** |
| `docs\HANDOFF-v2.3.md` 69 行 | **删** |

**目标结构**：

```
README.md            怎么装、怎么跑、怎么排错
docs/ARCHITECTURE.md 系统分层、记忆设计、显存预算
docs/HISTORY.md      决策记录（为什么这么选）
docs/PLAN.md         下一阶段任务
AGENTS.md            代理操作约定
```

---

## 七、执行顺序与风险

| 步骤 | 风险 | 预计 | 可回滚 |
|---|---|---|---|
| 1. 删死代码 | 极低 | 5 分钟 | 是（git） |
| 2. 配置统一 | 低 | 30 分钟 | 是 |
| 3. 补 5 个测试 | 低 | 1 小时 | 是 |
| 4. 文档合并 | 极低 | 20 分钟 | 是 |
| 5. 抽 tools/ | 中 | 2 小时 | 是 |
| 6. 抽 persona/ + router | 中 | 1 小时 | 是 |
| 7. 拆 server + index | 中高 | 2 小时 | 是 |
| 8. 合并重复实现 | 中 | 1 小时 | 是 |

**前置条件**：git 已经初始化，基线提交是 `fbe4d09`（工作区应干净）。不要再 `git init`、不要重建仓库；从基线开分支再动手。

```powershell
cd <local-path>
git status --short            # 应为空（或只有已知的未提交文件）
git switch -c refactor        # 从基线开分支，改完每步提交一次
```

---

## 八、不要动的东西

| 不要动 | 原因 |
|---|---|
| `persona.md` 的内容 | 语气是调过的，改字会变味 |
| `NUM_CTX=4096` | 降到 2048 会因工具定义过长丢人格（实测） |
| `hands.ps1` 的 DPI 处理 | 200% 缩放下坐标正确性依赖它 |
| `shared\` 下的运行时文件 | 记忆、日志、暂停标记都在里面 |
| Irodori 的 `voices\rinze-corpus\` | 1426 条参考 wav（游戏提取筛选），重建要几小时 |
| 训练脚本（`<local-path>\train`） | 独立于运行时，等重构完再整理 |
