import { decodeHtmlEntities } from '../thesis/displayText.js'

export function cleanPrimerClaimText(value) {
  let text = decodeHtmlEntities(value).replace(/\s+/g, ' ').trim()
  // Older primer output prefixed the topic before repeating its attribution.
  text = text.replace(/^[^:]{1,140}:\s*(?=according to\s)/i, '')
  const attribution = text.match(/^according to\s+([^,()]+)(?:\s*\([^)]*\))?\s*,\s*/i)
  if (attribution) {
    const publisher = attribution[1].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const repeated = new RegExp(`\\baccording to\\s+${publisher}(?:\\s*\\([^)]*\\))?\\s*,?\\s*`, 'ig')
    let seenFirst = false
    text = text.replace(repeated, match => {
      if (!seenFirst) { seenFirst = true; return match }
      return ''
    }).replace(/\s+([,.;:])/g, '$1').replace(/\s{2,}/g, ' ').trim()
    text = text.replace(new RegExp(`\\s+${publisher}\\.?$`, 'i'), '').trim()
  }
  return text.replace(/^([a-z])/, (_, first) => first.toUpperCase())
}

export function dedupePrimerClaims(claims) {
  const seen = new Set()
  return (claims ?? []).filter(claim => {
    const text = cleanPrimerClaimText(claim?.text)
    const signature = text.replace(/^according to\s+[^,]+,\s*/i, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    if (!signature || seen.has(signature)) return false
    seen.add(signature)
    return true
  })
}
