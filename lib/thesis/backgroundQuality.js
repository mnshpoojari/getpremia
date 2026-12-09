import { parseSections, splitSentences, stripCitations, citedIds } from './validate.js'

const SECTION_NAMES = new Set(['Market snapshot', 'Who is active', 'Valuation and economics', 'What the deal tape says', 'So what'])
const DANGLING_END = /\b(?:a|an|the|to|for|of|with|and|or|but|because|while|which|that|is|are|was|were|in|on|by|from|as|including|such as)\s*$/i
const DANGLING_START = /^(?:and|but|or|because|while|which|that)\b/i
const BROKEN_US_FRAGMENT = /\b(?:The\s+)?(?:U\.S\.|U\.K\.)\s+[A-Z][a-z]+\s+(?:on|about|for)\s+/i
const NAME_STOP = new Set(['A', 'An', 'The', 'This', 'That', 'These', 'Those', 'In', 'For', 'According', 'General', 'Context', 'Market', 'Local', 'Regional', 'Private', 'Strategic', 'Venture', 'Capital', 'United', 'States', 'United States', 'Global', 'EV', 'Revenue', 'EBITDA', 'CAGR', 'B2B', 'SaaS'])

function bodySentences(section) {
  return section.lines.flatMap(line => {
    const clean = line.replace(/^\s*[*-]\s+/, '').replace(/^\*\*[^*]+\*\*\s*/, '').trim()
    if (!clean || /^Basis\s*:/i.test(clean)) return []
    return splitSentences(clean)
  })
}

function plainText(value) {
  return stripCitations(value).replace(/\[(?:E)?\d{1,2}(?:\s*,\s*(?:E)?\d{1,2})*\]/g, '').replace(/\*\*/g, '')
}

function hasSourceCitation(value) {
  return /\[(?:E\d{1,2}|\d{1,2})(?:\s*,\s*(?:E)?\d{1,2})*\]/.test(String(value))
}

function sentenceProblem(sentence) {
  const plain = plainText(sentence).replace(/\(est\.\)/g, '').trim()
  if (!plain) return null
  if (BROKEN_US_FRAGMENT.test(plain) || DANGLING_START.test(plain) || DANGLING_END.test(plain)) return 'sentence_fragment'
  if (!/[.!?]$/.test(plain)) return 'missing_terminal_period'
  return null
}

function hasSpecifics(sentence, { geography = '', subject = '' } = {}) {
  let plain = plainText(sentence).replace(/\(est\.\)/g, '')
  for (const scopeLabel of [geography, subject].filter(Boolean)) {
    const escaped = String(scopeLabel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    plain = plain.replace(new RegExp(escaped, 'ig'), ' ')
  }
  if (/\d|%/.test(plain) || /\b(?:19|20)\d{2}\b/.test(plain)) return true
  const names = plain.match(/\b[A-Z][A-Za-z&.'’-]*(?:\s+[A-Z][A-Za-z&.'’-]*){1,3}\b/g) ?? []
  return names.some(name => !NAME_STOP.has(name) && !name.split(/\s+/).every(word => NAME_STOP.has(word)))
}

function citedActiveParticipant(line) {
  const citations = citedIds(line)
  const match = line.match(/^\s*[*-]\s+(.+?)\s+[—–-]\s+(VC|PE|strategic|operator|venture capital|private equity)\s*;\s*(?:sourced activity:\s*)?(.+)$/i)
  if (!match || (!citations.length && !hasSourceCitation(line))) return null
  const activity = plainText(match[3])
  if (!/\b(?:deal|fund|invest(?:ed|ment)?|acquir(?:ed|es|ing)|acquisition|transaction|financ(?:ed|ing))\b/i.test(activity)) return null
  if (!/\b(?:19|20)\d{2}\b|\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.test(activity)) return null
  const name = match[1].trim()
  if (!/[A-Z]/.test(name) || NAME_STOP.has(name)) return null
  return name.toLowerCase()
}

function isSourcedMultiple(sentence, geography, subject) {
  const plain = plainText(sentence)
  const metric = /\bEV\s*\/\s*(?:Revenue|EBITDA)\b/i.test(plain)
  const multiple = /\b\d+(?:\.\d+)?\s*x\b/i.test(plain)
  const year = /\b(?:19|20)\d{2}\b/.test(plain)
  const citation = citedIds(sentence).length > 0 || hasSourceCitation(sentence)
  const scope = [geography, subject].filter(Boolean).every(value => plain.toLowerCase().includes(String(value).toLowerCase()))
  return metric && multiple && year && citation && scope
}

export function validateBackgroundBriefing(text, { geography = '', subject = '' } = {}) {
  const violations = []
  for (const section of parseSections(text)) {
    if (!SECTION_NAMES.has(section.heading)) continue
    const sentences = bodySentences(section)
    for (const sentence of sentences) {
      const problem = sentenceProblem(sentence)
      if (problem) violations.push({ type: problem, hard: true, section: section.heading, sentence })
      if (['Market snapshot', 'So what'].includes(section.heading) && hasSpecifics(sentence, { geography, subject }) && !hasSourceCitation(sentence)) {
        violations.push({ type: 'uncited_background_fact', hard: true, section: section.heading, sentence })
      }
    }
    if (section.heading === 'Who is active') {
      const participants = new Set(section.lines.map(citedActiveParticipant).filter(Boolean))
      const hasNamedClaims = section.lines.some(line => hasSpecifics(line, { geography, subject }) && !hasSourceCitation(line))
      if (participants.size < 3 && hasNamedClaims) violations.push({ type: 'insufficient_sourced_participants', hard: true, section: section.heading, sentence: section.lines.join('\n') })
    }
    if (section.heading === 'Valuation and economics' && /\b(?:valuation|multiple|EV\s*\/\s*(?:Revenue|EBITDA)|\d+(?:\.\d+)?\s*x\s+revenue)\b/i.test(section.lines.join(' ')) && !sentences.some(sentence => isSourcedMultiple(sentence, geography, subject))) {
      const unsupportedMultiple = sentences.find(sentence => /\b\d+(?:\.\d+)?\s*x\b/i.test(plainText(sentence)))
      if (unsupportedMultiple) violations.push({ type: 'missing_sourced_multiple', hard: true, section: section.heading, sentence: unsupportedMultiple })
    }
  }
  return violations
}

export function finalizeBackgroundBriefing(text, { thin = false, geography = '', subject = '' } = {}) {
  const sections = parseSections(text)
  return sections.map(section => {
    if (!section.heading || !SECTION_NAMES.has(section.heading)) return section.lines.join('\n').trim()
    if (section.heading === 'Who is active') {
      const participants = new Set(section.lines.map(citedActiveParticipant).filter(Boolean))
      const lines = section.lines.flatMap(line => {
        if (!line.trim()) return []
        const bullet = line.match(/^\s*[*-]\s+/)?.[0] ?? ''
        const rest = line.slice(bullet.length)
        const kept = splitSentences(rest).filter(sentence => !sentenceProblem(sentence))
          .filter(sentence => !hasSpecifics(sentence, { geography, subject }) || hasSourceCitation(sentence))
        return kept.length ? [`${bullet}${kept.join(' ')}`] : []
      })
      if (participants.size < 3 && !lines.some(line => /current named participants could not be established/i.test(line))) lines.push('Current named participants could not be established comprehensively from available sources.')
      return `## Who is active\n${lines.join('\n') || 'General context: Typical participant groups vary by value chain and business model; current named participants could not be established from available sources.'}`
    }
    if (section.heading === 'Valuation and economics') {
      const sentences = bodySentences(section)
      if (!sentences.some(sentence => isSourcedMultiple(sentence, geography, subject))) {
        const lines = section.lines.flatMap(line => {
          if (!line.trim() || /^Basis\s*:/i.test(line.trim())) return []
          const kept = splitSentences(line).filter(sentence => !sentenceProblem(sentence))
            .filter(sentence => !/\b\d+(?:\.\d+)?\s*x\b/i.test(plainText(sentence)) || hasSourceCitation(sentence))
          return kept.length ? [kept.join(' ')] : []
        })
        if (!lines.some(line => /no sourced valuation multiples available/i.test(line))) lines.push('No sourced valuation multiples available for this sector and geography.')
        return `## Valuation and economics\n${lines.join('\n')}`
      }
    }
    const lines = section.lines.flatMap(line => {
      if (!line.trim() || /^Basis\s*:/i.test(line.trim()) || /^\s*###\s/.test(line)) return [line]
      const { bullet = '', label = '', rest = line } = (() => {
        const bullet = line.match(/^\s*[*-]\s+/)?.[0] ?? ''
        let rest = line.slice(bullet.length)
        const label = rest.match(/^\*\*[^*]+\*\*\s*/)?.[0] ?? ''
        rest = rest.slice(label.length)
        return { bullet, label, rest }
      })()
      const kept = splitSentences(rest).filter(sentence => !sentenceProblem(sentence)).filter(sentence => {
        if (!['Market snapshot', 'So what'].includes(section.heading) || !hasSpecifics(sentence, { geography, subject }) || hasSourceCitation(sentence)) return true
        if (section.heading === 'Market snapshot' && plainText(sentence).trim() === 'No sourced sector description available for this query.') return true
        return section.heading === 'Market snapshot' && /^\s*General context:/i.test(plainText(sentence)) && !hasSpecifics(sentence, { geography, subject }) && !/\d|%/.test(plainText(sentence))
      }).map(sentence => {
        let safe = sentence.replace(/\(est\.\)/g, marker => /\d/.test(stripCitations(sentence)) ? marker : '')
        if (section.heading === 'Market snapshot' && plainText(safe).trim() !== 'No sourced sector description available for this query.' && !hasSourceCitation(safe) && !hasSpecifics(safe, { geography, subject })) {
          safe = `General context: ${safe.replace(/^\s*General context:\s*/i, '')}`
        }
        return safe
      })
      return kept.length ? [`${bullet}${label}${kept.join(' ')}`] : []
    })
    const heading = section.heading === 'So what' && thin ? 'General diligence checklist (not derived from tracked data)' : section.heading
    return `## ${heading}\n${lines.join('\n').trim()}`
  }).filter(Boolean).join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
}
