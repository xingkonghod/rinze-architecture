# 安全层：谁在哪一步、按什么顺序

这份文档只讲**实际生效的顺序**，不讲理论。
改任何一层之前先读这里，否则很容易出现"一层开了把另一层架空"。

对应代码：`brain/index.js` 的工具循环、`agent.js` 的 dispatch。

---

## 一、两个模式开关决定谁在管

```js
const FULL = cfg.accessMode === 'full'        // 全权限模式
const USE_CRITIC = cfg.criticEnabled           // 云端 critic
```

**它们不是叠加关系，是按模式互斥的：**

| 配置 | 参数泄漏检查 | 云端 critic |
|---|---|---|
| `full` + `criticEnabled: true`（当前） | PFI 让位 | **在管** |
| `full` + `criticEnabled: false` | **PFI 接管** | 关 |
| 非 `full` + 任意 | **PFI 接管** | 关 |

**最后一行是关键**：只有 critic 真在跑，PFI 才让位。
2026-10-29 之前写的是 `FULL ? null : pfi.argLeak(...)`——full 模式一开 PFI 就整个关掉，
而 critic 的开关是独立的，两个都关的时候**没有任何提示**。已改成上面这张表的行为。

---

## 二、工具调用时的实际顺序

```
1. PFI 参数泄漏检查（critic 不在时）
   pfi.argLeak(guard, args)
   → 参数里出现本轮看过的网页/屏幕原文（连续 ≥16 字符）就拒
   这是注入的特征签名：攻击者写的字最终总要出现在参数里

2. 云端 critic（只在 full + criticEnabled 时）
   critic.gate({ userRequest, tool, args, tainted })
   → 拿「用户真正要什么」和「这个工具调用」比，不符就拒
   tainted = 本轮是否看过外部内容（网页/屏幕/剪贴板）

3. audit.record(...)
   只记录，不拦截。它是审计日志，不是闸门

4. runTool → 具体工具内部
   · shellallow.check(command)     确定性白名单，不认识就拒
   · confirmAction({tool}, guard)  PFI 阻断 → trustMode 放行
```

**顺序上的一个要点**：`shellallow` 在**工具内部**，比 critic 更后。
所以命令白名单挡住的命令，critic 根本看不到。这是对的——
确定性的检查应该在最前面，便宜且不会误判。

---

## 三、六个层各自管什么（不重叠的部分）

| 层 | 管什么 | 什么时候起作用 |
|---|---|---|
| `pfi.js` | 外部内容不能当参数用 | 每轮第一次调工具前 |
| `critic.js` | 这个动作是否符合用户的真实意图 | full 模式下每次工具调用 |
| `shellallow.js` | 命令形状是否在白名单里 | `run_shell` / `run_code` 内部 |
| `audit.js` | 记录做了什么 | 每次工具调用后（不拦截） |
| `askHonestStatus` | 没做成时不许说做成了 | 声称完成但没有工具结果时 |
| `groundInFacts` | 不许给事实添油加醋 | 问「关于他」的事时 |

**后两个不是安全层，是诚实层。** 它们防的是"说假话"，不是"做坏事"。
混在一起看会觉得有六道安全闸，实际只有前三道在防动作。

---

## 四、改这层的注意事项

**① 不要同时关掉两层。**
关 critic 之前先确认 PFI 会接管（看第一节的表）。
反过来说，开 full 模式等于把参数泄漏检查的**主要责任**交给云端 critic，
所以云端不可用时的行为要明确——现在 `critic.gate` 失败会怎样，见 `critic.js` 的实现。

**② 加新层之前先问：它和哪一层重复？**
2026-10-29 之前的状态是六层各写各的，没人说得清哪层在生效。
现在这张表就是答案。加新层必须更新这张表。

**③ 确定性的检查放最前，模型的判断放后面。**
`shellallow`（确定性白名单）在 `critic`（模型判断）之后是因为它在工具内部；
但逻辑上它应该更早——它零延迟、零成本、不会误判。
如果以后要重排，把 `shellallow` 提到 critic 之前。

---

## 五、还没解决的

**critic 失败时是「兜底放行」——已查清，并补了一道。**

```js
function fallback({ tool, args, tainted }) {
  if (catastrophic(args)) → 拒
  if (write_file 且受保护路径) → 拒
  return { allow: true, degraded: true }    // 其余全放行
}
```

云端挂了只挡自毁动作和受保护路径，**其余照做**。
而 full 模式又让 PFI 让了位——那一刻两层同时不在。

已补（2026-10-29）：`gate.allow && gate.degraded` 时再跑一次 `pfi.argLeak`，
参数里出现本轮看过的外部原文就拒，理由是「云端监督不可用，且参数里出现了外部原文」。
确定性检查不依赖网络，正好补上这个空档。

**外部内容标记（tainted）只记"这轮有没有看过"，不记"看了什么"。**
所以 critic 知道"脏了"但不知道脏在哪，判断依据全靠用户请求和工具参数。
这够用，但比"带上具体外部内容"弱。
