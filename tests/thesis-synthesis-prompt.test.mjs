import test from 'node:test'
import assert from 'node:assert/strict'
import { buildUnavailableBriefing, buildSynthesisPrompt, BRIEFING_LABELS } from '../lib/thesis/synthesisPrompt.ts'
import { parseSynthesisBriefing } from '../lib/thesis/format.js'
import { withRelevanceFallback } from '../lib/analysis/relevanceFallback.js'
import { buildHeuristicRelevanceMap, isCoreDealRelevant } from '../lib/analysis/relevance.ts'
import { GeminiSemaphore } from '../lib/thesis/geminiLimiter.js'

const base = {
  userInput: 'Dog food in China', rawQuery: 'dog food', subSector: 'dog food', sector: 'Retail & Consumer', geography: 'China',
  consensusState: 'INSUFFICIENT DATA', signalTier: 'insufficient', count30d: 0, count90d: 0, count365d: 0, mediaCount90d: 0,
  synthesisItems: [], backgroundSources: [], analysisCounts: { core30d: 0, core90d: 0, core12m: 0 },
  analysisRules: { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 },
  marketContext: null, sectorPrimer: [],
}

test('writer prompt keeps the exact niche central and requires a five-part briefing at zero deals', () => {
  const prompt = buildSynthesisPrompt(base)
  for (const label of BRIEFING_LABELS) assert.ok(prompt.includes(`**${label}.**`))
  assert.match(prompt, /Dog food in China/)
  assert.match(prompt, /too small to establish a trend/)
  assert.match(prompt, /must not replace or broaden the user's subject/)
  assert.match(prompt, /\(est\.\)/)
  assert.doesNotMatch(prompt, /use only supplied sources/i)
  assert.match(prompt, /substantive sector orientation, not a one-line definition/i)
  assert.match(prompt, /compact but substantive brief/i)
  assert.match(prompt, /typical participant archetypes and how they compete or partner/i)
  assert.match(prompt, /name up to two relevant tracked transactions from the deal list/i)
  assert.match(prompt, /explanation of the operating metrics that typically drive value/i)
  assert.match(prompt, /must still teach the reader about the sector if deal evidence is sparse/i)
  for (const section of ['Market snapshot', 'Who is active', 'Valuation and economics', 'What the deal tape says', 'So what']) assert.match(prompt, new RegExp(`\\*\\*${section.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\.\\*\\*`))
})

test('benchmark prompt carries metric-specific scope, date and citation; unverified figures are withheld', () => {
  const prompt = buildSynthesisPrompt({
    ...base,
    backgroundSources: [{ title: 'SaaS market outlook', content: 'Vertical B2B SaaS growth', source: 'Research', url: 'https://example.com/report', date: '2025-10-01' }],
    marketContext: {
      market_size: { value: 295, year: 2026, geography_scope: 'United States', segment_scope: 'SaaS (B2B/B2C scope not stated)', scope_match: 'unverified', source_name: 'Research', source_url: 'https://example.com/report', publication_date: '2025-10-01' },
      cagr: { value: 18, period: '2026-2031', geography_scope: 'United States', segment_scope: 'Vertical B2B SaaS', scope_match: 'narrower', source_name: 'Research', source_url: 'https://example.com/report', publication_date: '2025-10-01' },
    },
  })
  assert.match(prompt, /18 \(Vertical B2B SaaS, United States, 2026-2031, Research, published 2025-10-01, narrower segment only\) \[S1\]/)
  assert.match(prompt, /not found with verified scope, date, and source/)
  assert.match(prompt, /Do not describe a narrower-segment figure as applying to the whole sector/)
})

test('label parser converts five paragraphs and preserves an unparseable draft', () => {
  const draft = `${BRIEFING_LABELS.map(label => `**${label}.** Informative generic prose for this section.`).join('\n\n')}\n\nBasis: supplied evidence.`
  const parsed = parseSynthesisBriefing(draft)
  assert.equal(parsed.parsed, true)
  for (const label of BRIEFING_LABELS) assert.ok(parsed.text.includes(`## ${label}`))
  assert.match(parsed.text, /Basis: supplied evidence/)
  assert.equal(parseSynthesisBriefing('Raw writer response').text, 'Raw writer response')
})

test('five-section parser keeps a So what Basis sentence and strips only the final basis line', () => {
  const draft = `${BRIEFING_LABELS.map(label => `**${label}.** Informative prose.`).join('\n\n')}\nBasis: Investigate local margins and distribution.\n\nBasis: zero tracked deals.`
  const parsed = parseSynthesisBriefing(draft)
  assert.equal(parsed.parsed, true)
  assert.match(parsed.text, /## So what\nInformative prose\.\nBasis: Investigate local margins and distribution\./)
  assert.match(parsed.text, /Basis: zero tracked deals\./)
})

test('provider failure fallback contains only retry message and real sourced figures', () => {
  const text = buildUnavailableBriefing(base)
  assert.equal(text, 'Briefing unavailable, please retry.')
  assert.doesNotMatch(text, /organizations that provide products and services/i)
  const withFigure = buildUnavailableBriefing({ ...base, backgroundSources: [{ title: 'Market report', content: 'Annual revenue reached USD 40 million.', source: 'Research Co', url: 'https://example.com/report', date: '2025-01-01' }] })
  assert.match(withFigure, /Briefing unavailable, please retry\./)
  assert.match(withFigure, /USD 40 million\. \[S1\]/)
})

test('429 relevance retries once and then uses the heuristic result without dropping matching deals', async () => {
  let modelCalls = 0
  const headlines = [
    { title: "China's Waggy Feast dog food maker raises $10m for expansion", url: 'https://example.test/waggy' },
    { title: 'China battery materials startup raises $10m', url: 'https://example.test/battery' },
    { title: 'US pet food company acquires a Chinese logistics provider', url: 'https://example.test/logistics' },
  ]
  const heuristicCount = [...buildHeuristicRelevanceMap(headlines, 'Retail & Consumer', 'China', 'dog food', 'deal').values()]
    .filter(match => isCoreDealRelevant(match, 'Retail & Consumer', 'China')).length
  const waitDurations = []
  let degraded = false
  const result = await withRelevanceFallback(async () => {
    modelCalls++
    throw Object.assign(new Error('quota limit'), { status: 429 })
  }, () => {
    degraded = true
    return buildHeuristicRelevanceMap(headlines, 'Retail & Consumer', 'China', 'dog food', 'deal')
  }, async ms => waitDurations.push(ms))
  assert.equal(modelCalls, 2)
  assert.deepEqual(waitDurations, [1_000])
  assert.equal(degraded, true)
  const resultingCoreDealCount = [...result.values()].filter(match => isCoreDealRelevant(match, 'Retail & Consumer', 'China')).length
  assert.equal(heuristicCount, 1)
  assert.equal(resultingCoreDealCount, heuristicCount)
})

test('Gemini semaphore never runs more than three calls at once', async () => {
  const semaphore = new GeminiSemaphore(3)
  let active = 0
  let maximum = 0
  await Promise.all(Array.from({ length: 9 }, () => semaphore.withSlot(async () => {
    active++
    maximum = Math.max(maximum, active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
  })))
  assert.equal(maximum, 3)
})
