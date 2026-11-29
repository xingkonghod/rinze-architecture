'use strict'
// 叙事编造的确定性传感器（2026-11-01）
//
// 依据 Anchored Recall（Zenodo 21444242, 2026-07）：
//   **Self-report is not a sensor.** 让模型审自己的输出，等于让它给自己判卷，
//   它和生成器共享同一套失败模式。
//   Sensor 必须是**不查模型的确定性代码**：可单测、不可被生成器绕过。
//
// 再加上 Honest Lying（arXiv 2605.29463, ICML 2026 Workshop）的发现：
//   反思式记忆会**强化**错误信念而不是纠正它。
//   修法是把开放式的自我诊断换成**程序化的信号提取**（0% → 86%）。
//
// 为什么这条路对对话记忆特别成立（他们论文里的关键论证）：
//   > 在对话记忆里真值是免费的——**库存本身就是真值**。
//   所以不需要 oracle，只要把回复里的具体信息和"召回集合 + 当前这句话"
//   对一遍就行。
//
// ---- 今天三次失败给的设计约束 ----
//   1. 不能改提示词（加了「不要贴事实列表」，模型连核对都放弃了）
//   2. 不能再用模型当裁判（groundInFacts 是模型，已证明不可靠）
//   3. 判据要窄、要准，宁可漏也不要误伤（误伤会让正常对话变成「记不清」）
//
// ---- 传感器只看什么 ----
//   只抓**关于用户的具体断言**：她说「您……」，里面带数字/日期/星期/时间词，
//   而那些东西不在召回的记忆里、也不在用户这句话里 —— 那就是漂移。
//   普通措辞（「我听着」「您回来了」）不含具体信息，不碰。

// 具体性词：能凭空冒出来、且能与记忆核对的东西
const DATE_TIME_WORDS = [
  '昨天', '前天', '明天', '后天', '今天', '今晚', '昨晚',
  '上周', '本周', '下周', '上个月', '这个月', '下个月',
  '去年', '今年', '明年', '当时', '那次', '上次',
  '早上', '上午', '中午', '下午', '傍晚', '晚上', '深夜', '凌晨',
  '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日', '星期天',
  '周一', '周二', '周三', '周四', '周五', '周六', '周日',
]

// 「您」后面的具体断言：第二人称 + 具体信息 = 必须来自记忆或这句话本身
const SECOND_PERSON = /您|你/

/**
 * 从文本里抽出「具体信息」——数字、日期/星期/时间词、明显的地点词。
 * 只做词表和数字匹配，不引模型。
 */
function extractSpecifics(text) {
  const t = String(text || '')
  const found = new Set()

  // 数字（含 2.5 这类小数、三个/两杯这类数量）
  for (const m of t.match(/[0-9]+(?:\.[0-9]+)?/g) || []) found.add(m.toLowerCase())
  for (const m of t.match(/[一二两三四五六七八九十]+\s*(?:个|杯|点|号|次|天|年|月|日|遍)/g) || []) found.add(m)

  // 日期/时间词
  for (const w of DATE_TIME_WORDS) if (t.includes(w)) found.add(w)

  return [...found]
}

/**
 * 传感器：给定「她的回复」「召回的记忆文本」「用户这句话」，返回没有依据的具体信息。
 *
 * 刻意做成同步、纯函数、无 IO —— 这样能脱离模型单测。
 *
 * @param {string} reply        她生成的回复
 * @param {string} recalledText 召回的记忆（原文拼接或回忆文本）
 * @param {string} userMessage  用户这一句
 * @returns {{drift: string[], checked: number, secondPerson: boolean}}
 */
function sense(reply, recalledText, userMessage) {
  const text = String(reply || '')
  const ground = String(recalledText || '') + '\n' + String(userMessage || '')

  // 没有第二人称就不管——她说自己的事、描述天气、答工具结果，都不该被这条拦
  const secondPerson = SECOND_PERSON.test(text)
  if (!secondPerson) return { drift: [], checked: 0, secondPerson: false }

  const specifics = extractSpecifics(text)
  if (!specifics.length) return { drift: [], checked: 0, secondPerson: true }

  const lowerGround = ground.toLowerCase()
  const drift = specifics.filter((s) => !lowerGround.includes(String(s).toLowerCase()))
  return { drift, checked: specifics.length, secondPerson: true }
}

module.exports = { sense, extractSpecifics }
