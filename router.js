'use strict'
// 路由：短闲聊 / 要动手 / 带图 → 本地；长文 / 技术 → 云端。
// 这些特征词和顺序都是实测调出来的，改前先看 docs/REFACTOR-CHECKLIST.md 第八节。

const { lastUserText, hasImage } = require('./text')

const DEEP_HINTS =
  /(代码|报错|错误|调试|实现|架构|设计|分析|对比|方案|规划|步骤|为什么|原理|算法|数学|证明|翻译|总结|写一[篇段个]|帮我写|解释|推理|计算|公式|论文|报告|函数|递归|线程|内存|接口|依赖|编译|部署|重构|数据库|框架|性能|优化|正则|并发|缓存|索引|事务|bug|debug)/

// 要动手的话：这些词一出现就必须留在本地，因为工具只装在本地这条路。
const ACTION_HINTS =
  /(打开|点一下|点开|点击|双击|输入|按下|按一下|关掉|关闭|切到|切换|滑|滚动|拖|复制|粘贴|帮我打开|帮我点|帮我输|在浏览器|用鼠标|用键盘|截图|屏幕上|任务栏|地址栏|搜索框)/

// 本地 context 只有 2048 token，系统提示词占掉约一半，输入再长就会把人格挤出去。
const LOCAL_TEXT_LIMIT = 420

// 倾诉、日常这类话优先留在本地：陪伴是本地最大的价值，也最不该计费。
// 「方案」「分析」这些词在闲聊里也会出现（"又被叫去改了两版方案"），
// 所以情感信号要压过关键词。
const CASUAL_HINTS =
  /(累|困|饿|开心|难过|烦|无聊|寂寞|想你|陪我|聊天|说说|今天|昨晚|睡|吃|上班|下班|回家|心情|郁闷|难受|高兴|嘻嘻|哈哈)/

// 真正的技术活：这些词出现才是真的该上云
const TECH_STRONG = /(代码|报错|函数|算法|架构|实现|调试|语法|编译|部署|接口|依赖|重构|性能|内存泄漏|并发)/

// 刚用工具看过东西时的追问：这些内容只在本地，云端拿不到，所以留在本地
const FOLLOWUP_HINTS = /(总结|概括|继续|接着|上面|刚才|这个|那个|它|文件|内容|详细|展开|第一段|第二段|多少字|字数|读一下|看看)/

function createRoute({ force, cloudReady, hasRecent }) {
  return function route(messages) {
    if (force === 'local' || force === 'cloud') return force
    if (hasImage(messages)) return 'local' // 云端这个模型不看图，视觉只能本地
    const text = lastUserText(messages).trim()
    if (!cloudReady()) return 'local'

    // 要动手的一律本地：云端没有工具，去了就只能说话不动手。
    // 这条必须排在 DEEP_HINTS 前面——「帮我打开浏览器看看这个报错」既像要动手又像要分析。
    if (ACTION_HINTS.test(text)) return 'local'

    // 闲聊里有技术词也不算技术问题（"今天改了两版方案，累死了"）
    if (CASUAL_HINTS.test(text) && !TECH_STRONG.test(text)) return 'local'

    // 刚用工具看过文件/目录，追问「总结」「继续」时留在本地——云端没有这些内容
    if (hasRecent && hasRecent() && FOLLOWUP_HINTS.test(text)) return 'local'

    if (DEEP_HINTS.test(text)) return 'cloud'

    // 长度限制跟显存无关（num_ctx 是加载时预分配的，来多长都占那么多）。
    // 真正的原因是 context window 只有 2048 token，系统提示词就吃掉一半，
    // 输入太长会把人格和最近的对话挤出去。
    if (text.length >= LOCAL_TEXT_LIMIT) return 'cloud'

    return 'local'
  }
}

module.exports = { createRoute }
