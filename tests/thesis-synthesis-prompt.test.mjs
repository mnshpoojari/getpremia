import test from 'node:test'
import assert from 'node:assert/strict'
import { buildFallbackBriefing, buildSynthesisPrompt, BRIEFING_LABELS } from '../lib/thesis/synthesisPrompt.ts'
import { parseSynthesisBriefing } from '../lib/thesis/format.js'

const base = {
  userInput: 'Dog food in China', rawQuery: 'dog food', subSector: 'dog food', sector: 'Retail & Consumer', geography: 'China',
  consensusState: 'INSUFFICIENT DATA', signalTier: 'insufficient', count30d: 0, count90d: 0, count365d: 0, mediaCount90d: 0,
  synthesisItems: [], backgroundSources: [], analysisCounts: { core30d: 0, core90d: 0, core12m: 0 },
  analysisRules: { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 },
}

test('writer prompt keeps the exact niche central and requires a five-part briefing at zero deals', () => {
  const prompt = buildSynthesisPrompt(base)
  for (const label of BRIEFING_LABELS) assert.ok(prompt.includes(`**${label}.**`))
  assert.match(prompt, /Dog food in China/)
  assert.match(prompt, /too small to establish a trend/)
  assert.match(prompt, /must not replace or broaden the user's subject/)
})

test('label parser converts five paragraphs and preserves an unparseable draft', () => {
  const draft = `${BRIEFING_LABELS.map(label => `**${label}.** Informative generic prose for this section.`).join('\n\n')}\n\nBasis: supplied evidence.`
  const parsed = parseSynthesisBriefing(draft)
  assert.equal(parsed.parsed, true)
  for (const label of BRIEFING_LABELS) assert.ok(parsed.text.includes(`## ${label}`))
  assert.match(parsed.text, /Basis: supplied evidence/)
  assert.equal(parseSynthesisBriefing('Raw writer response').text, 'Raw writer response')
})

test('deterministic fallback always contains five sections, exact count windows and unavailable note', () => {
  const text = buildFallbackBriefing(base)
  for (const label of BRIEFING_LABELS) assert.ok(text.includes(`**${label}.**`))
  assert.match(text, /0 deals in the last 90 days and 0 in the last 12 months/)
  assert.match(text, /Generated without AI synthesis \(provider unavailable\)/)
})
