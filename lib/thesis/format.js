// Formatting repairs applied to model output before it is validated and rendered.
import { decodeHtmlEntities } from './displayText.js'

// Puts every "## " / "### " heading on its own line with a blank line before it, and turns inline "* " bullets
// ("* A reversal... * A decline...") into real line-separated bullets. Bold labels and citations are left alone.
const SUB_BLOCK_LABELS = [
  'The Reality', 'The Macro Context', 'The Execution Angle', 'Surprising Observation', 'Why This Matters',
  'What Most People Miss', 'Alternative Interpretation', 'What Data Would Change The View',
  'Investors', 'Founders', 'Corporates', 'Advisors',
]
const LABEL_GLUED_RE = new RegExp(`(\\S)[ \\t]*(\\*\\*(?:${SUB_BLOCK_LABELS.join('|')}):?\\*\\*:?)`, 'g')

export function normaliseThesisMarkdown(text) {
  if (typeof text !== 'string' || !text) return ''
  let out = decodeHtmlEntities(text).replace(/\r\n/g, '\n').replace(/[ \t]*\[S\d{1,2}\]/gi, '').replace(/^[ \t]+/gm, '')

  // A heading glued onto the end of a sentence or paragraph.
  out = out.replace(/([^\n#])[ \t]*(#{2,3}[ \t]+[A-Z])/g, '$1\n\n$2')

  // Bold sub-block labels start their own paragraph, even right after a citation such as [8].
  out = out
    .split('\n')
    .map(line => {
      if (/^\s*#{2,3}\s/.test(line)) return line
      const lead = line.match(/^\s*(?:[*-]\s+)?/)[0].length
      return line.slice(0, lead) + line.slice(lead).replace(LABEL_GLUED_RE, '$1\n\n$2')
    })
    .join('\n')

  // Inline bullets: " * Text" appearing after other text on the same line.
  out = out
    .split('\n')
    .map(line => {
      if (/^\s*#{2,3}\s/.test(line)) return line
      return line
        .replace(/([.!?:\]])[ \t]+\*[ \t]+(?=\S)(?!\*\*)/g, '$1\n* ')
        .replace(/(\S)[ \t]+\*[ \t]+(?=[A-Z"'(\[]|\*\*)/g, '$1\n* ')
    })
    .join('\n')

  // Exactly one blank line before every heading and after it.
  out = out.replace(/([^\n])\n(#{2,3}\s)/g, '$1\n\n$2')
  out = out.replace(/^(#{2,3}\s[^\n]*)\n(?!\n)/gm, '$1\n\n')
  out = out.replace(/\n{3,}/g, '\n\n')
  return out.replace(/^[ \t]+/gm, '').trim()
}

export const SYNTHESIS_SECTION_LABELS = [
  'Market snapshot',
  'Who is active',
  'Valuation and economics',
  'What the deal tape says',
  'So what',
]

// Converts the writer's labelled paragraphs into stable UI headings. If the
// expected labels are not all present, preserve the original response intact.
export function parseSynthesisBriefing(raw) {
  const text = String(raw ?? '').trim()
  const escaped = SYNTHESIS_SECTION_LABELS.map(label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`\\*\\*(${escaped.join('|')})\\.?\\*\\*\\s*`, 'g')
  const matches = Array.from(text.matchAll(pattern))
  if (matches.length !== SYNTHESIS_SECTION_LABELS.length || new Set(matches.map(match => match[1])).size !== SYNTHESIS_SECTION_LABELS.length) {
    return { text, parsed: false }
  }
  const first = matches[0].index ?? 0
  if (text.slice(0, first).trim()) return { text, parsed: false }
  const basisMatches = Array.from(text.matchAll(/^Basis:/gim))
  const basisIndex = basisMatches.length ? basisMatches[basisMatches.length - 1].index : -1
  const sections = matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length
    const end = index + 1 < matches.length ? matches[index + 1].index ?? text.length : basisIndex >= 0 ? basisIndex : text.length
    return { label: match[1], body: text.slice(start, end).trim() }
  })
  if (sections.some(section => !section.body)) return { text, parsed: false }
  const basis = basisIndex >= 0 ? text.slice(basisIndex).trim() : ''
  return {
    text: `${sections.map(section => `## ${section.label}\n${section.body}`).join('\n\n')}${basis ? `\n\n${basis}` : ''}`,
    parsed: true,
  }
}
