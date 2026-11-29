'use strict'

// The renderer's exact return is the evidence, not recallText or a second query.
// Facts are already inside that rendered text; never add unseen/untruncated facts.
const { sense } = require('./narrative-sensor')

function createEvidenceSnapshot({ recalled = '', manualMemory = '', userText = '' } = {}) {
  recalled = String(recalled || '')
  manualMemory = String(manualMemory || '')
  userText = String(userText || '')
  const factBlock = recalled.match(/【关于他[^\n]*?】([^\n]*)/)
  return Object.freeze({
    recalled,
    factsText: factBlock ? factBlock[1] : '',
    manualMemory,
    userText,
    ground: [manualMemory, recalled].filter(Boolean).join('\n'),
  })
}

function senseEvidence(reply, evidence) {
  return sense(reply, evidence ? evidence.ground : '', evidence ? evidence.userText : '')
}

module.exports = { createEvidenceSnapshot, senseEvidence }