import test from 'node:test'
import assert from 'node:assert/strict'
import { finalizeBackgroundBriefing, validateBackgroundBriefing } from '../lib/thesis/backgroundQuality.js'
import { buildFallbackBriefing } from '../lib/thesis/synthesisPrompt.ts'
import { parseSynthesisBriefing } from '../lib/thesis/format.js'
import { metricSegmentScope } from '../lib/tavilyResearch.ts'

test('benchmark scope distinguishes a narrower proxy from an unverified whole-sector match', () => {
  assert.deepEqual(metricSegmentScope('US SaaS Market: Vertical B2B leads at 18% CAGR', 'B2B SaaS'), {
    segment_scope: 'Vertical B2B', scope_match: 'narrower',
  })
  assert.deepEqual(metricSegmentScope('B2B SaaS market expected to grow at 12% CAGR', 'B2B SaaS'), {
    segment_scope: 'B2B SaaS', scope_match: 'exact',
  })
  assert.deepEqual(metricSegmentScope('SaaS market size reaches $295bn', 'B2B SaaS'), {
    segment_scope: 'SaaS (B2B/B2C scope not stated)', scope_match: 'unverified',
  })
})

test('fragmented or uncited market snapshot sentences are flagged and removed by finalizer', () => {
  const draft = `## Market snapshot\nThe U.S. Information on deal activity is often found within broader technology indices, with many companies remaining private.\nGeneral context: Demand is fueled by digital transformation.`
  const violations = validateBackgroundBriefing(draft, { geography: 'United States', subject: 'B2B SaaS' })
  assert.ok(violations.some(item => item.type === 'sentence_fragment'))
  assert.ok(violations.some(item => item.type === 'uncited_background_fact'))
  const final = finalizeBackgroundBriefing(draft)
  assert.doesNotMatch(final, /U\.S\. Information/)
  assert.match(final, /General context: Demand is fueled by digital transformation\./)
})

test('fragment validator catches U.S. and bare abbreviation endings plus cut-off source lead', () => {
  const draft = `## Market snapshot\nCoverage is concentrated in the U.S.\nThis approach is common in Inc.\nSources estimate total market activity.`
  const violations = validateBackgroundBriefing(draft)
  assert.equal(violations.filter(item => item.type === 'sentence_fragment').length, 3)
  const final = finalizeBackgroundBriefing(draft)
  assert.doesNotMatch(final, /Coverage is concentrated|This approach is common|Sources estimate total/)
})

test('cited descriptive overview survives while uncited names and digits do not', () => {
  const allowed = `## Market snapshot\nGeneral context: Demand is driven by operational efficiency and workflow integration.\nA report describes 18% growth in Acme Systems in 2025 [1].`
  const result = finalizeBackgroundBriefing(allowed)
  assert.match(result, /Demand is driven by operational efficiency/)
  assert.match(result, /18% growth in Acme Systems in 2025 \[1\]/)

  const unsafe = finalizeBackgroundBriefing(`## Market snapshot\nGeneral context: Acme Systems has 18% share.`)
  assert.doesNotMatch(unsafe, /Acme Systems|18%/)
})

test('who-active and valuation claims require evidence; thin So what gets an explicit general label', () => {
  const draft = `## Who is active\nSutter Hill Ventures is a leading investor.\nGeneral context: Typical participants include specialist vendors, distribution partners, and financial sponsors.\n\n## Valuation and economics\nSaaS companies trade at 10x revenue.\nGeneral context: Revenue durability, retention, margin profile, and capital needs shape the economics.\n\n## So what\nPrioritize customer retention diligence.`
  const violations = validateBackgroundBriefing(draft, { geography: 'United States', subject: 'B2B SaaS' })
  assert.ok(violations.some(item => item.type === 'insufficient_sourced_participants'))
  assert.ok(violations.some(item => item.type === 'missing_sourced_multiple'))
  const final = finalizeBackgroundBriefing(draft, { thin: true })
  assert.doesNotMatch(final, /Sutter Hill Ventures/)
  assert.match(final, /Typical participants include specialist vendors, distribution partners, and financial sponsors\./)
  assert.match(final, /Current named participants could not be established comprehensively from available sources\./)
  assert.doesNotMatch(final, /trade at 10x revenue/)
  assert.doesNotMatch(final, /Revenue durability, retention, margin profile/)
  assert.equal((final.match(/No sourced valuation multiples available for this sector and geography\./g) ?? []).length, 1)
  assert.match(final, /## General diligence checklist \(not derived from tracked data\)/)
})

test('rich sourced background retains named activity and scoped valuation details', () => {
  const draft = `## Market snapshot\nGeneral context: Software providers serve business workflows through subscription products.\nThe market was valued at USD 295 billion in United States in 2025 [1].\n\n## Who is active\n- Acme Capital — VC; sourced activity: Fund III closed in 2024 [2].\n- Northstar Partners — PE; sourced activity: acquired a software group in 2025 [3].\n- Orbit Systems — strategic; sourced activity: announced a platform acquisition in 2025 [4].\n\n## Valuation and economics\nEV/Revenue was 6x for B2B SaaS in United States, published 2025 [5].\n\n## What the deal tape says\n5 deals in the last 90 days and 12 deals in the last 12 months were tracked.\n\n## So what\nThe tracked sample supports comparing disclosed transaction structures [1].`
  const result = finalizeBackgroundBriefing(draft, { geography: 'United States', subject: 'B2B SaaS' })
  for (const name of ['Acme Capital', 'Northstar Partners', 'Orbit Systems']) assert.ok(result.includes(name))
  assert.match(result, /EV\/Revenue was 6x for B2B SaaS in United States, published 2025 \[5\]/)
  assert.match(result, /## So what/)
})

test('zero-deal checklist contains no reference to tracked transactions', () => {
  const raw = buildFallbackBriefing({
    userInput: 'Pet food in China', sector: 'Pet Food', geography: 'China',
    count90d: 0, count365d: 0, signalTier: 'insufficient',
    analysisRules: { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 },
    backgroundSources: [], marketContext: null,
  })
  const text = finalizeBackgroundBriefing(parseSynthesisBriefing(raw).text, { thin: true, geography: 'China', subject: 'Pet Food' })
  const checklist = text.split('## General diligence checklist (not derived from tracked data)')[1]
  assert.match(checklist, /revenue quality, customer retention, customer concentration, and contract terms/i)
  assert.doesNotMatch(checklist, /tracked transaction/i)
  assert.match(text, /General context: Depending on the value chain, the ecosystem can include scaled operators/)
  assert.match(text, /No sourced valuation multiples available for this sector and geography\./)
})

test('missing sector overview uses one neutral message without echoing sector or geography', () => {
  const cases = [
    ['Pet Food', 'China'],
    ['Quantum Sensors', 'Japan'],
    ['Urban Mining', 'Peru'],
  ]
  const rendered = cases.map(([sector, geography]) => {
    const raw = buildFallbackBriefing({
      userInput: `${sector} in ${geography}`, sector, geography,
      count90d: 0, count365d: 0, signalTier: 'insufficient',
      backgroundSources: [], marketContext: null,
    })
    const parsed = parseSynthesisBriefing(raw)
    const final = finalizeBackgroundBriefing(parsed.text, { thin: true, subject: sector, geography })
    return final.match(/^## Market snapshot\s*\n([\s\S]*?)(?=\n## |$)/)?.[1]?.trim()
  })
  assert.deepEqual(rendered, Array(3).fill('No sourced sector description available for this query.'))
  for (const [index, [sector, geography]] of cases.entries()) {
    assert.doesNotMatch(rendered[index], new RegExp(`${sector}|${geography}`, 'i'))
  }
})
