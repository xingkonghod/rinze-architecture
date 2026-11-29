const { extractSpecifics } = require('./narrative-sensor')

module.exports = {
  decide({ confidence, reply, grounded, threshold = -1.0 }) {
    // 处理置信度
    if (typeof confidence !== 'number' || isNaN(confidence) || confidence === Infinity || confidence === -Infinity) {
      return {
        downgrade: false,
        novel: [],
        confLow: false
      }
    }
    const confLow = confidence < threshold
    
    // 提取回复和记忆中的具体信息
    const replySpecifics = extractSpecifics(reply)
    const groundedSpecifics = extractSpecifics(grounded)
    
    // 计算新词：回复中具体信息 - 记忆中具体信息
    const novel = replySpecifics.filter(specific => !groundedSpecifics.includes(specific))
    
    // 双信号降级：置信度低 + 有新词
    const downgrade = confLow && novel.length > 0
    
    return {
      downgrade,
      novel,
      confLow
    }
  }
}
