import test from 'node:test'
import assert from 'node:assert/strict'
import {
  analyseThesis,
  citationsToSources,
  citedIds,
  countSectionsWithContent,
  describeProblems,
  missingHeadings,
  parseCriticJson,
  splitSentences,
} from '../lib/thesis/validate.js'
import { runThesisPipeline } from '../lib/thesis/orchestrate.js'
import { buildSectorOverviewPrompt, getSectorOverview, validateGeneratedSectorOverview } from '../lib/thesis/sectorOverview.js'

const entries = [
  { id: 'E1', type: 'deal_fact', text: 'Northgate bought Alder Pay for $48 million', source: 'Reuters', url: 'https://example.com/1', date: '2025-03-01' },
  { id: 'E2', type: 'headline_only', text: 'Alder Pay sold', source: 'FT', url: 'https://example.com/2', date: '2025-03-02' },
  { id: 'E3', type: 'research_regulation', text: 'The regulator requires a licence', source: 'Gov', url: null, date: null },
]

const goodDraft = `## Market snapshot

The regulator requires a licence before any change of control [E3]. Financial services providers meet local customer and business needs.

## Who is active

Local institutions serve consumers and businesses through digital channels.

## Valuation and economics

Revenue depends on customer adoption, pricing, and service costs.

## What the deal tape says

Tracked sources show 1 deal in the last 90 days and 2 deals in the last 12 months for Financial Services in United Kingdom (classification scope: core-12m). The 90-day directional threshold is 2 deals. There are too few tracked deals to establish a trend.

## So what

Verify local operators and comparable-company economics before drawing a market-wide conclusion.`

const params = {
  userInput: 'Payments in the UK',
  sector: 'Financial Services',
  geography: 'United Kingdom',
  consensusState: 'QUIET',
  count30d: 0,
  count90d: 1,
  count365d: 2,
  mediaCount90d: 3,
  sourceCount: 2,
  signalTier: 'insufficient',
  analysisContext: {
    classification: { direction: 'Early signal (limited data)', strength: 'Low', scope: 'core-12m', rule: 'early-signal-core-12m', scopeLabel: 'core deals over 12 months' },
    counts: { core90d: 1, core12m: 2 },
    rules: { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 },
  },
  confidencePercent: 10,
  activeMonths: 1,
  expansionDescription: null,
  marketContext: null,
  synthesisItems: [{ title: 'Alder Pay sold', url: 'https://example.com/2', published_date: '2025-03-02', source: 'FT' }],
}

const isQuota = err => /429|quota/i.test(String(err?.message ?? err))

test('citedIds reads single and grouped ids', () => {
  assert.deepEqual(citedIds('A [E1]. B [E2, E3]. C [E4][E5].'), ['E1', 'E2', 'E3', 'E4', 'E5'])
})

test('splitSentences keeps citations and abbreviations together', () => {
  const s = splitSentences('Acme Inc. bought U.S. assets [E1]. Another sentence here [E2].')
  assert.equal(s.length, 2)
})

test('unknown citation ids are hard violations and the sentence is removed', () => {
  const text = '## Market Brief\n\nNorthgate paid a lot [E9]. Another sentence stays here [E1].'
  const { violations, cleaned } = analyseThesis(text, { entryIds: ['E1'], signalTier: 'strong' })
  assert.equal(violations.filter(v => v.type === 'unknown_citation' && v.hard).length, 1)
  assert.ok(!cleaned.includes('[E9]'))
  assert.ok(cleaned.includes('[E1]'))
})

test('stage language is blocked for insufficient data; limited data only blocks strong stage claims', () => {
  const text = '## Market Brief\n\nThe sector shows strong momentum [E1]. Buyers are active [E1].'
  const insufficient = analyseThesis(text, { entryIds: ['E1'], signalTier: 'insufficient' })
  assert.equal(insufficient.violations.filter(v => v.type === 'stage_trend').length, 1)
  assert.ok(!insufficient.cleaned.includes('momentum'))
  const limited = analyseThesis(text, { entryIds: ['E1'], signalTier: 'limited' })
  assert.equal(limited.violations.filter(v => v.type === 'stage_trend').length, 1)
  assert.ok(!limited.cleaned.includes('momentum'))
  const directional = analyseThesis('## Market Brief\n\nThe small sample leans toward deal activity [E1].', { entryIds: ['E1'], signalTier: 'limited' })
  assert.equal(directional.violations.filter(v => v.type === 'stage_trend').length, 0)
  const overclaim = analyseThesis('## Market Brief\n\nThe sector has consensus [E1].', { entryIds: ['E1'], signalTier: 'limited' })
  assert.equal(overclaim.violations.filter(v => v.type === 'stage_trend').length, 1)
  const strong = analyseThesis(text, { entryIds: ['E1'], signalTier: 'strong' })
  assert.equal(strong.violations.filter(v => v.type === 'stage_trend').length, 0)
  assert.ok(strong.cleaned.includes('momentum'))
})

test('uncited numbers are logged but the sentence is kept', () => {
  const text = '## Market Brief\n\nThe deal was worth $50 million last year.'
  const { violations, cleaned } = analyseThesis(text, { entryIds: ['E1'], signalTier: 'strong' })
  assert.equal(violations.length, 1)
  assert.equal(violations[0].hard, false)
  assert.ok(cleaned.includes('$50 million'))
})

test('citation-free descriptive prose in The sector is exempt, but figures and named organizations still need citations', () => {
  const descriptive = analyseThesis('## The sector\n\nTransactions can include acquisitions, minority investments, and partnerships.', {
    entryIds: [], signalTier: 'strong', scopeNames: ['Fintech', 'India'],
  })
  assert.equal(descriptive.violations.some(v => v.type === 'uncited_fact'), false)

  const specific = analyseThesis('## The sector\n\nAcme Group operates a payments platform in 2025.', {
    entryIds: [], signalTier: 'strong', scopeNames: ['Fintech', 'India'],
  })
  assert.equal(specific.violations.filter(v => v.type === 'uncited_fact').length, 1)
  assert.equal(specific.violations[0].hard, false)
})

test('Gemini-written uncited descriptive sector overview survives validation', () => {
  const overview = '## The sector\n\nThis sector provides digital tools for business operations. Transactions can involve software platforms, specialist providers, and strategic partnerships.\n\n## What the data says\n\nTracked sources show 1 deal in the last 90 days and 2 deals in the last 12 months for Financial Services in United Kingdom (classification scope: core-12m). The sample is too small to establish a trend.'
  const result = analyseThesis(overview, {
    entryIds: [], signalTier: 'insufficient', analysisContext: { counts: { core90d: 1, core12m: 2 } },
    scopeNames: ['Financial Services', 'United Kingdom', 'core-12m'],
  })
  assert.equal(result.violations.some(v => v.type === 'uncited_fact'), false)
  assert.match(result.cleaned, /This sector provides digital tools/)
  assert.match(result.cleaned, /Transactions can involve software platforms/)
})

test('validator replaces internal scope codes with plain language while preserving count checks', () => {
  const raw = `## The sector\n\nFinancial services supports business and consumer financial needs.\n\n## What the data says\n\nTracked sources show 1 deal in the last 90 days and 2 deals in the last 12 months for Financial Services in United Kingdom (classification scope: core-12m).`
  const result = analyseThesis(raw, {
    entryIds: [], signalTier: 'limited', analysisContext: { counts: { core90d: 1, core12m: 2 } },
    scopeNames: ['Financial Services', 'United Kingdom', 'core-12m'],
  })
  assert.doesNotMatch(result.cleaned, /core-12m|classification scope/i)
  assert.match(result.cleaned, /in the 12-month window/i)
  assert.equal(result.violations.some(v => v.type === 'analysis_count_mismatch' || v.type === 'analysis_count_missing'), false)
  const mismatch = analyseThesis(raw.replace('1 deal in the last 90 days', '2 deals in the last 90 days'), {
    entryIds: [], signalTier: 'limited', analysisContext: { counts: { core90d: 1, core12m: 2 } },
  })
  assert.ok(mismatch.violations.some(v => v.type === 'analysis_count_mismatch'))
})

test('sector overview catalogue covers parser sectors and validates generated prose for unknown sectors', () => {
  for (const sector of ['Fintech', 'AI & Data Infrastructure', 'Defence & Aerospace', 'Climate Infrastructure', 'Logistics & Supply Chain', 'Healthcare IT', 'Education Tech', 'Robotics', 'Agriculture Tech', 'Semiconductors', 'Real Estate', 'Cybersecurity', 'Energy']) {
    assert.ok(getSectorOverview(sector), `missing overview for ${sector}`)
    assert.doesNotMatch(getSectorOverview(sector), /\d|\b[A-Z][a-z]+\s+[A-Z][a-z]+\b/)
  }
  assert.ok(getSectorOverview('Education Technology'))
  const prompt = buildSectorOverviewPrompt('Specialty Materials', 'Kenya')
  assert.match(prompt, /Do not include any numbers, dates, named companies, named organizations, or proper nouns/i)
  assert.equal(validateGeneratedSectorOverview('This sector supplies specialized materials. Transactions include acquisitions and partnerships.'), 'This sector supplies specialized materials. Transactions include acquisitions and partnerships.')
  assert.equal(validateGeneratedSectorOverview('The Acme Group leads this field. Transactions follow its model.'), null)
  assert.equal(validateGeneratedSectorOverview('This sector had 3 major deals.'), null)
})

test('the sources section is exempt from the uncited-fact check', () => {
  const text = '## What our sources show\n\nTracked sources show 4 deal records in 90 days.'
  const { violations } = analyseThesis(text, { entryIds: [], signalTier: 'strong' })
  assert.equal(violations.length, 0)
})

test('labels survive when a later sentence in the line is removed', () => {
  const text = '## Market Brief\n\n**The Reality:** Fine statement here today [E1]. Bad claim here [E7].'
  const { cleaned } = analyseThesis(text, { entryIds: ['E1'], signalTier: 'strong' })
  assert.ok(cleaned.includes('**The Reality:** Fine statement here today [E1].'))
  assert.ok(!cleaned.includes('E7'))
})

test('missingHeadings lists absent sections', () => {
  assert.deepEqual(missingHeadings(goodDraft), [])
  assert.deepEqual(missingHeadings('## The sector\n\nText here now.'), ['Who is active', 'Valuation and economics', 'What the deal tape says', 'So what'])
})

test('countSectionsWithContent ignores empty sections and guard boilerplate', () => {
  assert.equal(countSectionsWithContent(goodDraft).count, 5)
  const hollow = '## Market snapshot\n\n## Who is active\n\n## Valuation and economics\n\n## What the deal tape says\n\nOne real honest sentence here.\n\n## So what'
  assert.equal(countSectionsWithContent(hollow).count, 1)
})

test('citationsToSources numbers ids by first use and strips raw ids', () => {
  const { text, sources } = citationsToSources('First [E3]. Second [E1, E3]. Gone [E9].', entries)
  assert.equal(text, 'First [1]. Second [2][1]. Gone.')
  assert.deepEqual(sources.map(s => [s.n, s.id]), [[1, 'E3'], [2, 'E1']])
  assert.ok(!/\[E\d+\]/.test(text))
})

test('parseCriticJson tolerates fences and bad output', () => {
  assert.equal(parseCriticJson('```json\n{"issues":[{"line":"x y z","problem":"generic","fix":"be specific"}]}\n```').length, 1)
  assert.deepEqual(parseCriticJson('not json'), [])
  assert.deepEqual(parseCriticJson('{"issues":[{"nope":1}]}'), [])
})

test('describeProblems lists each kind of problem', () => {
  const lines = describeProblems({
    violations: [{ type: 'unknown_citation', id: 'E9', sentence: 'S1' }, { type: 'uncited_fact', sentence: 'S2' }, { type: 'stage_trend', sentence: 'S3' }],
    criticIssues: [{ line: 'L', problem: 'generic', fix: 'be specific' }],
    missing: ['Market Brief'],
  })
  assert.equal(lines.length, 5)
})

function makeCall(responses) {
  const calls = []
  const call = async (model, prompt, opts) => {
    calls.push({ model, prompt, opts })
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next
  }
  return { call, calls }
}

const run = (call, over = {}) => runThesisPipeline({
  params, entries, writerModel: 'writer-x', criticModel: 'critic-y', call, isQuota, ...over,
})

test('clean draft: writer + critic only, no retry, citations converted', async () => {
  const { call, calls } = makeCall([goodDraft, '{"issues":[]}'])
  const r = await run(call)
  assert.equal(r.meta.model_calls, 2)
  assert.equal(r.meta.retry_ran, false)
  assert.equal(r.meta.fallback, false)
  assert.deepEqual(calls.map(c => c.model), ['writer-x', 'critic-y'])
  assert.equal(calls[1].opts.json, true)
  assert.ok(!/\[E\d+\]/.test(r.thesis))
  assert.equal(r.meta.evidence_available, 3)
  assert.equal(r.meta.evidence_cited, 1)
  assert.equal(r.meta.evidence_headline_only, 1)
  assert.equal(r.thesis_sources.length, 1)
})

test('critic issues trigger exactly one retry, never a second loop', async () => {
  const { call, calls } = makeCall([
    goodDraft,
    '{"issues":[{"line":"Buyers must plan for that step.","problem":"generic","fix":"name the step"}]}',
    goodDraft,
    '{"issues":[{"line":"still bad","problem":"generic","fix":"x"}]}',
  ])
  const r = await run(call)
  assert.equal(r.meta.retry_ran, true)
  assert.equal(r.meta.model_calls, 3)
  assert.equal(calls.length, 3)
  assert.ok(calls[2].prompt.includes('PROBLEMS FOUND IN THAT DRAFT'))
  assert.ok(calls[2].prompt.includes('name the step'))
})

test('a draft with an unknown citation is retried and cleaned', async () => {
  const bad = goodDraft.replace('[E3]', '[E9]')
  const { call } = makeCall([bad, '{"issues":[]}', bad])
  const r = await run(call)
  assert.equal(r.meta.retry_ran, true)
  assert.ok(r.meta.hard_violations >= 1)
  assert.ok(!r.thesis.includes('E9'))
  assert.ok(!r.thesis.includes('paid $48 million'))
})

test('critic failure does not stop the pipeline', async () => {
  const { call } = makeCall([goodDraft, new Error('boom')])
  const r = await run(call)
  assert.equal(r.meta.fallback, false)
  assert.equal(r.meta.retry_ran, false)
})

test('writer quota error retries then renders deterministic sections when both models fail', async () => {
  const { call } = makeCall([new Error('429 Too Many Requests: quota exceeded')])
  const r = await run(call)
  assert.equal(r.meta.quota_error, true)
  assert.equal(r.meta.fallback, true)
  assert.equal(r.meta.fallback_reason, 'writer_retry_empty')
  assert.match(r.thesis, /^## Market snapshot/)
  assert.match(r.thesis, /Live background research was unavailable for this request\. Retry to load sourced context\./)
  assert.match(r.thesis, /## Who is active/)
  assert.match(r.thesis, /## Valuation and economics/)
  assert.match(r.thesis, /## What the deal tape says/)
})

test('an empty section is repaired with deterministic analysis instead of suppressing the thesis', async () => {
  const hollow = '## The sector\n\n## What the data says'
  const { call } = makeCall([hollow, '{"issues":[]}', hollow])
  const r = await run(call)
  assert.equal(r.meta.fallback, true)
  assert.equal(r.meta.fallback_reason, 'validator_repaired')
  assert.ok(r.thesis.startsWith('## Market snapshot'))
  assert.match(r.thesis, /## What the deal tape says/)
  assert.match(r.thesis, /## Who is active/)
  assert.ok(r.thesis.length > 100)
})

test('when every writer sentence fails validation, every section receives deterministic fallback text', async () => {
  const invalid = `## The sector

An unsupported company acted [E9].

## What the data says

Tracked sources show 8 deals in the last 90 days and 9 deals in the last 12 months for Financial Services in United Kingdom.`
  const { call } = makeCall([invalid, '{"issues":[]}', invalid])
  const r = await run(call)
  assert.equal(r.meta.retry_ran, true)
  assert.ok(['validator_repaired', 'empty_section_repaired'].includes(r.meta.fallback_reason))
  assert.match(r.thesis, /^## Market snapshot/)
  assert.match(r.thesis, /## What the deal tape says\n\n1 deal in the last 90 days and 2 deals in the last 12 months/)
  assert.match(r.thesis, /## Who is active/)
  assert.match(r.thesis, /## Valuation and economics/)
  assert.match(r.thesis, /## So what/)
  assert.ok(r.thesis.length > 100)
})

test('no evidence keeps deterministic analysis visible if the writer is empty', async () => {
  const { call, calls } = makeCall([])
  const r = await run(call, { entries: [] })
  assert.equal(calls.length, 1)
  assert.equal(r.meta.fallback_reason, 'writer_empty')
  assert.match(r.thesis, /^## Market snapshot/)
  assert.match(r.thesis, /Live background research was unavailable for this request\. Retry to load sourced context\./)
  assert.match(r.thesis, /## Who is active/)
  assert.match(r.thesis, /## Valuation and economics/)
  assert.match(r.thesis, /## What the deal tape says/)
})

test('retry is skipped when too much time has passed', async () => {
  const { call } = makeCall([goodDraft.replace('[E3]', '[E9]'), '{"issues":[]}'])
  let t = 0
  const r = await run(call, { now: () => (t += 45_000), startedAt: 0 })
  assert.equal(r.meta.retry_ran, false)
  assert.equal(r.meta.model_calls, 1)
})
