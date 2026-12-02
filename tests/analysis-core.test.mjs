import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ANALYSIS_RULES,
  classifyAnalysis,
  buildThinDataPremiaRead,
  getWideningTierCounts,
  parseAnalysisQuery,
  pluralize,
  relevanceScore,
  tagDealScope,
  validateAnalysis,
  validateNarrativeCounts,
  resultsSectionState,
} from '../lib/analysis/core.js'

test('query parsing keeps recognized sector and geography across broad and narrow queries', () => {
  const cases = [
    ['AI in United Arab Emirates', 'AI & Data Infrastructure', 'United Arab Emirates'],
    ['fintech in India', 'Fintech', 'India'],
    ['climate tech in Singapore', 'Climate Infrastructure', 'Singapore'],
    ['logistics in Southeast Asia', 'Logistics & Supply Chain', 'Southeast Asia'],
    ['defence and aerospace in India', 'Defence & Aerospace', 'India'],
    ['renewable energy in Brazil', 'Energy', 'Brazil'],
    ['healthcare IT in United States', 'Healthcare IT', 'United States'],
    ['education technology in Kenya', 'Education Tech', 'Kenya'],
    ['robotics in Germany', 'Robotics', 'Germany'],
    ['agriculture technology in Nigeria', 'Agriculture Tech', 'Nigeria'],
    ['semiconductors in Taiwan', 'Semiconductors', 'Taiwan'],
    ['real estate in UK', 'Real Estate', 'United Kingdom'],
  ]
  for (const [query, sector, geography] of cases) {
    const parsed = parseAnalysisQuery(query)
    assert.equal(parsed.sector, sector, query)
    assert.equal(parsed.geography, geography, query)
    assert.ok(parsed.provided_terms.length > 0, query)
  }
})

test('sector-only and geography-only queries retain scope and supplied terms', () => {
  const sectorOnly = parseAnalysisQuery('fintech')
  assert.equal(sectorOnly.scope, 'sector-only')
  assert.equal(sectorOnly.sector, 'Fintech')
  const geographyOnly = parseAnalysisQuery('in Japan')
  assert.equal(geographyOnly.scope, 'geography-only')
  assert.equal(geographyOnly.geography, 'Japan')
  const unrecognized = parseAnalysisQuery('AI sovereign compute in UAE')
  assert.deepEqual(unrecognized.provided_terms, ['AI', 'sovereign', 'compute', 'in', 'UAE'])
})

test('unrecognized sector queries preserve the user topic for search instead of replacing it with geography', () => {
  const dogFood = parseAnalysisQuery('Dog Food in China')
  assert.equal(dogFood.sector, 'Other')
  assert.equal(dogFood.geography, 'China')
  assert.equal(dogFood.raw_query, 'Dog Food')

  const niche = parseAnalysisQuery('Search for mycelium packaging sector in Japan')
  assert.equal(niche.geography, 'Japan')
  assert.equal(niche.raw_query, 'mycelium packaging')
})

test('niche relevance requires the requested topic as well as the geography', () => {
  assert.equal(relevanceScore("China's Zhongwei Semiconductor raises funding", '', 'Retail & Consumer', 'China', 'Dog Food').accepted, false)
  assert.equal(relevanceScore('China dog food producer raises funding', '', 'Retail & Consumer', 'China', 'Dog Food').accepted, true)
})

test('deterministic Premia Read names the user niche rather than only the broad taxonomy bucket', () => {
  const analysis = {
    query: { sector: 'Retail & Consumer', raw_query: 'Dog Food', geography: 'China' },
    counts: { core90d: 0, core12m: 0 },
    rules: ANALYSIS_RULES,
    classification: { direction: 'Insufficient Data' },
  }
  assert.match(buildThinDataPremiaRead(analysis), /for Dog Food in China/)
})

test('relevance gate rejects unrelated sources and accepts sources matching both dimensions', () => {
  assert.equal(relevanceScore('UAE security posture and Hormuz tensions', '', 'AI & Data Infrastructure', 'United Arab Emirates').accepted, false)
  assert.equal(relevanceScore('Body mass index study in the United Arab Emirates', '', 'AI & Data Infrastructure', 'United Arab Emirates').accepted, false)
  assert.equal(relevanceScore('UAE national artificial intelligence programme expands', '', 'AI & Data Infrastructure', 'United Arab Emirates').accepted, true)
  assert.equal(relevanceScore('AI infrastructure funding in Singapore', '', 'AI & Data Infrastructure', 'Singapore').accepted, true)
})

test('deal scope uses target company geography and sector, not investor location', () => {
  const outbound = tagDealScope({
    sector: 'AI & Data Infrastructure', geography: 'United States', targetSector: 'artificial intelligence',
    targetGeography: 'India', investorGeography: 'United States',
  })
  assert.equal(outbound.is_core, false)
  assert.equal(outbound.is_outbound, false)
  const explicitlyOutbound = tagDealScope({
    sector: 'AI & Data Infrastructure', geography: 'United States', targetSector: 'AI software',
    targetGeography: 'India', investorGeography: 'United States', outbound: true,
  })
  assert.equal(explicitlyOutbound.is_core, true)
  assert.equal(explicitlyOutbound.is_outbound, true)
  const adjacent = tagDealScope({
    sector: 'AI & Data Infrastructure', geography: 'United Arab Emirates', targetSector: 'robotics',
    targetGeography: 'UAE', sectorMatchHint: false,
  })
  assert.equal(adjacent.is_adjacent, true)
  assert.equal(adjacent.is_core, false)
})

test('tier counts keep widened evidence separate from core counts', () => {
  assert.deepEqual(getWideningTierCounts({ core90d: 1, core180d: 2, core12m: 4, widenedSector12m: 3, regionalDeals12m: 2, regional12m: 5, adjacent12m: 2 }), {
    core90d: 1, core180d: 2, core12m: 4, widenedSector12m: 3, regionalDeals12m: 2, regional12m: 5, adjacent12m: 2,
  })
})

test('classification is deterministic across 90-day, historical and widened tiers', () => {
  assert.deepEqual(classifyAnalysis({ core90d: 0, core180d: 0, core12m: 0 }), {
    direction: 'Insufficient Data', strength: 'Low', scope: 'insufficient', widenedCount: 0, rule: 'no-relevant-items-after-widening',
  })
  assert.equal(classifyAnalysis({ core90d: 0, core12m: 1 }).direction, 'Early signal (limited data)')
  assert.equal(classifyAnalysis({ core90d: 0, widenedSector12m: 2 }).scope, 'widened-sector-12m')
  assert.equal(classifyAnalysis({ core90d: 0, regional12m: 1 }).scope, 'regional-12m')
  assert.equal(classifyAnalysis({ core90d: 0, regional12m: 1 }).direction, 'Insufficient Data')
  assert.equal(classifyAnalysis({ core90d: 0, regionalDeals12m: 1 }).scope, 'regional-deals-12m')
  assert.equal(classifyAnalysis({ core90d: 0, adjacent12m: 1 }).scope, 'adjacent-12m')
  assert.equal(classifyAnalysis({ core90d: 2, corePrior90d: 1, coreSources: 2 }).direction, 'Accelerating')
  assert.equal(classifyAnalysis({ core90d: 2, corePrior90d: 2, coreSources: 2 }).direction, 'Steady')
  assert.equal(classifyAnalysis({ core90d: 2, corePrior90d: 3, coreSources: 2 }).direction, 'Cooling')
  assert.equal(ANALYSIS_RULES.MIN_CORE_DEALS_FOR_DIRECTIONAL, 2)
})

test('Defence and Aerospace fixture is early signal from the 12-month window, not a 90-day directional result', () => {
  const evidence = { core90d: 1, core180d: 1, core12m: 2, widenedSector12m: 2, regionalDeals12m: 0, regional12m: 13, adjacent12m: 0, coreSources: 2 }
  const classification = classifyAnalysis(evidence)
  assert.equal(classification.direction, 'Early signal (limited data)')
  assert.equal(classification.scope, 'core-12m')
  assert.equal(classification.rule, 'early-signal-core-12m')
  assert.equal(ANALYSIS_RULES.MIN_CORE_DEALS_FOR_DIRECTIONAL, 2)
  const analysis = {
    query: { sector: 'Defence & Aerospace', geography: 'India' },
    counts: { ...evidence },
    rules: ANALYSIS_RULES,
    classification,
  }
  const read = buildThinDataPremiaRead(analysis)
  assert.match(read, /1 deal in the last 90 days for Defence & Aerospace in India/)
  assert.match(read, /2 deals in the last 12 months/)
  assert.match(read, /early signal only: the 90-day directional threshold is 2 deals/)
  assert.equal(read.split(/[.!?]+/).filter(sentence => sentence.trim()).length, 2)
  assert.equal(validateNarrativeCounts(read, analysis.counts, analysis.rules).valid, true)
  assert.equal(validateNarrativeCounts(read.replace('1 deal', '2 deals'), analysis.counts, analysis.rules).valid, false)
  assert.equal(validateNarrativeCounts(read.replace('threshold is 2 deals', 'threshold is 3 deals'), analysis.counts, analysis.rules).valid, false)
})

test('narrative count validator catches a count that differs from its matching Analysis window', () => {
  const counts = { core90d: 1, core12m: 2 }
  const rules = { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 }
  assert.equal(validateNarrativeCounts('1 deal in the last 90 days; 2 deals in the last 12 months. The 90-day threshold is 2 deals.', counts, rules).valid, true)
  const mismatch = validateNarrativeCounts('2 deals in the last 90 days; 1 deal in the last 12 months. The 90-day threshold is 2 deals.', counts, rules)
  assert.equal(mismatch.valid, false)
  assert.ok(mismatch.failures.some(failure => failure.includes('core90d')))
  assert.ok(mismatch.failures.some(failure => failure.includes('core12m')))
  assert.equal(validateNarrativeCounts('Tracked activity remains sparse.', counts, rules).valid, false)
  const extraNumber = validateNarrativeCounts('1 deal in the last 90 days; 2 deals in the last 12 months. The 90-day threshold is 2 deals. Coverage spans 2026.', counts, rules)
  assert.equal(extraNumber.valid, false)
  assert.ok(extraNumber.failures.some(failure => failure.includes('unvalidated narrative number 2026')))
})

test('completed thin-data sections resolve to explicit insufficient states, never loading skeletons', () => {
  const sections = ['chart', 'dealTape', 'evidence', 'context', 'thresholds']
  for (const section of sections) {
    const state = resultsSectionState({ loaded: true, hasData: false })
    assert.equal(state, 'insufficient', `${section} should resolve as insufficient after analysis loads`)
    assert.notEqual(state, 'loading', `${section} must not retain a skeleton after analysis loads`)
  }
  assert.equal(resultsSectionState({ loaded: false, hasData: false }), 'loading')
})

test('validator catches count drift, duplicate claims, missing citations and unrelated context', () => {
  const evidence = { core90d: 1, core180d: 1, core12m: 1, corePrior90d: 0, coreSources: 1 }
  const classification = classifyAnalysis(evidence)
  const base = {
    query: { sector: 'AI & Data Infrastructure', geography: 'United Arab Emirates' },
    evidence, counts: { core90d: 1 }, classification, rules: ANALYSIS_RULES,
    context: { primer: [], sources: [], items: [] },
  }
  assert.equal(validateAnalysis(base).valid, true)
  const bad = {
    ...base,
    counts: { core90d: 2 },
    context: {
      sources: [{ id: 1, source: 'Example', date: '2026-01-01', url: 'https://example.com' }],
      primer: [{ claims: [
        { text: 'UAE AI investments grew.', sourceIds: [1] },
        { text: 'UAE AI investments grew.', sourceIds: [1] },
        { text: 'An uncited claim.', sourceIds: [] },
      ] }],
      items: [{ title: 'Nuclear power in the UAE', source: 'Example', date: '2026-01-01', url: 'https://example.com/nuclear', tier: 'Regional context' }],
    },
  }
  const result = validateAnalysis(bad)
  assert.equal(result.valid, false)
  assert.ok(result.failures.some(failure => failure.includes('count')))
  assert.ok(result.failures.some(failure => failure.includes('duplicate')))
  assert.ok(result.failures.some(failure => failure.includes('citation')))
  assert.ok(result.failures.some(failure => failure.includes('unrelated')))
})

test('shared pluralization handles singular and plural count labels', () => {
  assert.equal(pluralize(1, 'tracked deal'), '1 tracked deal')
  assert.equal(pluralize(2, 'tracked deal'), '2 tracked deals')
  assert.equal(pluralize(1, 'transaction', 'transactions'), '1 transaction')
})
