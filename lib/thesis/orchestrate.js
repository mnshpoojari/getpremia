import { applySignalSectionGuard } from './guard.js'
import { buildDeterministicSectorAnalysis, repairRequiredThesisSections } from './deterministic.js'
import { buildSectorOverviewPrompt, getSectorOverview, validateGeneratedSectorOverview } from './sectorOverview.js'
import { normaliseThesisMarkdown } from './format.js'
import { isOldEntry } from './evidenceParse.js'
import {
  analyseThesis,
  buildCriticPrompt,
  citationsToSources,
  countSectionsWithContent,
  describeProblems,
  missingHeadings,
  parseCriticJson,
  SECTION_HEADINGS,
} from './validate.js'

const CRITIC_BY_MS = 32_000
const RETRY_BY_MS = 40_000
const HARD_STOP_MS = 56_000
const WRITER_TIMEOUT_MS = 30_000
const MIN_SECTIONS_WITH_CONTENT = 2
// Mirrors WRITER_MAX_OUTPUT_TOKENS in config.ts (this file is plain JS so tests can import it directly).
const WRITER_MAX_OUTPUT_TOKENS = 3500

function formatEvidence(entries) {
  return entries
    .map(e => {
      const tag = e.type === 'headline_only' ? '(HEADLINE ONLY) ' : ''
      const old = isOldEntry(e) ? `(OLDER THAN 24 MONTHS: ${String(e.date).slice(0, 4)}) ` : ''
      const src = [e.source, e.date].filter(Boolean).join(', ')
      return `[${e.id}] ${tag}${old}${e.text}${src ? ` — ${src}` : ''}`
    })
    .join('\n')
}

export function buildWriterPrompt(params, entries, asOfDate) {
  const sector = params.sector || 'unspecified sector'
  const focus = params.searchTopic?.trim() || sector
  const geography = params.geography || 'unspecified geography'
  const analysisDirection = params.analysisContext?.classification?.direction
  const earlySignal = analysisDirection === 'Early signal (limited data)'
  const insufficient = analysisDirection
    ? analysisDirection === 'Insufficient Data'
    : String(params.signalTier).toLowerCase() === 'insufficient'
  const limited = earlySignal || String(params.signalTier).toLowerCase() === 'limited'
  const classificationInstructions = earlySignal
    ? `Analysis.classification is Early signal (${params.analysisContext.classification.scope}). State that the evidence is thin, report the supplied exact-scope counts and period, attribute every factual and interpretive claim to its cited source, and do not extrapolate a trend from the early signal.`
    : insufficient
      ? 'Analysis.classification is Insufficient Data. This is background research, not a deal signal. Attribute every factual and interpretive claim to its cited source and make no deal-stage or deal-trend inference.'
      : 'Analysis.classification supports a directional synthesis only to the extent the supplied tracked counts and cited sources support it. Attribute every factual and interpretive claim to its cited source.'
  return `You are Premia's sector analyst. Write a briefing on this thesis the way a deal professional would talk in a committee room: plain, specific, direct.

THE RULE
The output always has exactly two sections: "The sector" and "What the data says". Never suppress either section because deal data is thin or absent.
The briefing should leave a reader able to explain the sector for about a minute, even when the tracked deal sample is small or empty. Deal counts describe Premia's tracked sample, not the whole sector.
The user's requested focus is "${focus}". Keep the briefing centered on this exact topic; the broader taxonomy label is only a grouping aid and must not replace the requested focus.
In "The sector", explain the products and customers, value chain and revenue models, structural demand and supply drivers, competitive structure, typical transaction forms, and disclosure limits. Prefer useful facts about this sector in this geography. Name active companies or other participants and explain their roles when EVIDENCE supports them. Include market size, growth/CAGR, margins, or valuation benchmarks only when EVIDENCE supports them; state the source, geography and period, and keep global or regional figures clearly scoped. If sources do not establish a participant, metric, or geography-specific fact, say that the available sources do not establish it rather than guessing. You may use general sector knowledge for non-specific description, but do not present it as researched local fact. Cite every specific figure, named company, date, regulator, or other geography-specific factual claim from EVIDENCE. Never invent sector-specific facts.
In "What the data says", report the 90-day and 12-month tracked deal counts from Analysis.counts plainly and use Analysis.classification.scope. Use only the matching Analysis.counts values and Analysis.rules thresholds for tracked statistics. For Early signal and Insufficient Data, state the counts and windows and explicitly say the sample is too small to establish a trend. Do not extrapolate a trend from thin evidence.
Translate Analysis.classification.scope into plain language such as "in the 12-month window" or "in the 90-day window". Never print internal scope codes such as "core-12m" or "regional-deals-12m".
Entries marked (HEADLINE ONLY) support only what the headline literally says. Do not add a buyer type, price, rationale or implication for them.
Benchmarks keep the geography scope they were given; never present a global figure as local.
RECENCY: tracked activity windows are the last 90 days first, then the last 12 months. Evidence older than 12 months must be explicitly framed as historical, either with "Earlier context" or its year, and never presented as current. Entries marked (OLDER THAN 24 MONTHS) may only be used as historical background and must never be cited in current-sector claims. Elsewhere, name their year. Entries with no date should not be presented as current either.
ATTRIBUTION: attribute every figure. Counts from the tracked set are "our tracked deals". Third-party statistics are attributed to the publisher. Never place a third-party total next to tracked counts without that label.
Absence of tracked deals is a coverage limitation, not evidence of low activity. Never infer disinterest, a frozen market or a finished cycle from sparse data. Never describe a sector as "quiet" or "inactive".
${insufficient ? `The signal tier is "${params.signalTier}": make no claim about market stage, trend, momentum, consensus, consolidation, velocity, or an emerging theme anywhere in the briefing. Do not use these thin-data phrases: "emerging theme", "early capital positioning", "durable", "institutional-led growth", "suggests momentum". Describe only observed items; state what cannot be concluded and what evidence would change the call.` : limited ? `The signal tier is "limited": the sample has fewer than three tracked deals. Describe the named observations cautiously and do not claim a market-wide trend, consensus, consolidation, or proven momentum. Do not use these phrases: "emerging theme", "early capital positioning", "durable", "institutional-led growth", "suggests momentum".` : `The signal tier is "${params.signalTier}": stage or trend claims are allowed only where the tracked counts below support them.`}
CLASSIFICATION INSTRUCTIONS: ${classificationInstructions}

REQUIRED OUTPUT: use exactly these markdown headings in this order, each followed by concise prose.
## The sector
Give the sector overview first, then cover the value chain, business models and competitive structure. Use cited, geography-specific source evidence for participants and available market or valuation metrics. Make any evidence gaps explicit; do not fill them with guesses. Keep general descriptions free of numbers, dates and named companies.
## What the data says
State the 90-day and 12-month tracked deal counts, the Analysis classification scope, and the evidence limits. Strong classifications may describe patterns directly supported by the counts. Early signal must be cautious and make no trend extrapolation. Insufficient data must state that the sample is too small to establish a trend and what additional evidence would change the assessment.
Close with the most useful open questions or evidence that would sharpen the picture. Do not give investment instructions or a recommendation.

Return only the briefing. Do not add an introduction.

SEARCH CONTEXT
Thesis: ${params.userInput}
Sector: ${sector}
Requested focus: ${focus}
Geography: ${geography}
As of: ${asOfDate}
Search expansion: ${params.expansionDescription ?? 'No query expansion was needed.'}
Tracked deals, 90d: ${params.count90d}
Tracked deals, 12m: ${params.count365d ?? params.count90d}
${earlySignal ? `Analysis classification: ${analysisDirection}` : `Signal tier: ${params.signalTier}`}

ANALYSIS (authoritative; copied from Analysis.classification, Analysis.counts, and Analysis.rules)
Classification: ${JSON.stringify(params.analysisContext?.classification ?? { direction: params.signalTier, strength: 'unknown', scope: 'unknown', rule: 'unknown', scopeLabel: 'not supplied' })}
Counts: ${JSON.stringify(params.analysisContext?.counts ?? { core90d: params.count90d, core12m: params.count365d })}
Rules: ${JSON.stringify(params.analysisContext?.rules ?? {})}
${params.sectorOverview ? `SECTOR OVERVIEW (written separately and checked for numbers and names; use as generic descriptive prose):\n${params.sectorOverview}` : ''}

EVIDENCE
${formatEvidence(entries)}`
}

function buildRetryPrompt(basePrompt, draft, problems) {
  return `${basePrompt}

YOUR PREVIOUS DRAFT
${draft}

PROBLEMS FOUND IN THAT DRAFT
${problems.map((p, i) => `${i + 1}. ${p}`).join('\n')}

Rewrite the whole briefing, in the same format, fixing every problem. Keep what was already good. Do not add any fact that is not in the evidence list.`
}

// Runs write -> validate + critic -> at most one revision -> cleanup.
// `call` and `isQuota` are injected so the flow can be tested without a model.
export async function runThesisPipeline({ params, entries, writerModel, criticModel, call, isQuota, now = Date.now, startedAt = now(), criticEnabled = true, deadlineMs = HARD_STOP_MS }) {
  const asOfDate = new Date().toISOString().slice(0, 10)
  const meta = {
    model_calls: 0,
    retry_ran: false,
    fallback: false,
    fallback_reason: null,
    quota_error: false,
    evidence_available: entries.length,
    evidence_cited: 0,
    evidence_headline_only: entries.filter(e => e.type === 'headline_only').length,
    hard_violations: 0,
    soft_violations: 0,
    critic_issues: 0,
    sections_with_content: 0,
    writer_ms: 0,
    writer_output_tokens: null,
    writer_ms_per_100_tokens: null,
    validator_ms: 0,
    guard_ms: 0,
    convert_ms: 0,
  }
  const elapsed = () => now() - startedAt
  const noteError = err => { if (isQuota(err)) meta.quota_error = true }

  const deterministic = async (reason, { providerUnavailable = false, text } = {}) => {
    meta.fallback = true
    meta.fallback_reason = reason
    let fallbackParams = params
    if (!text && !providerUnavailable && !params.sectorOverviewAttempted && !getSectorOverview(params.sector) && deadlineMs - elapsed() > 0) {
      try {
        meta.model_calls++
        const overview = await call(writerModel, buildSectorOverviewPrompt(params.sector, params.geography, params.searchTopic), {
          timeoutMs: Math.min(4_000, deadlineMs - elapsed()),
          label: 'sector_overview',
          maxOutputTokens: 220,
        })
        const checkedOverview = validateGeneratedSectorOverview(overview)
        if (checkedOverview) fallbackParams = { ...params, sectorOverview: checkedOverview }
      } catch {
        // The neutral configured fallback is used when the optional overview call fails.
      }
    }
    const generated = text
      ? { thesis: text }
      : buildDeterministicSectorAnalysis(fallbackParams, { providerUnavailable, entries })
    const converted = citationsToSources(generated.thesis, entries)
    meta.sections_with_content = 2
    meta.evidence_cited = converted.sources.length
    return { thesis: converted.text, thesis_sources: converted.sources, meta }
  }

  const basePrompt = buildWriterPrompt(params, entries, asOfDate)
  const entryIds = entries.map(e => e.id)
  const check = text => {
    const analysisContext = params.analysisContext ?? {
      classification: { direction: String(params.signalTier).toLowerCase() === 'insufficient' ? 'Insufficient Data' : 'Directional', scope: 'not supplied' },
      counts: { core90d: params.count90d, core12m: params.count365d ?? params.count90d },
      rules: {},
    }
    const analysis = analyseThesis(text, {
      entryIds,
      signalTier: params.signalTier,
      entries,
      count90d: params.count90d,
      analysisContext,
      scopeNames: [params.sector, params.geography, analysisContext.classification?.scope],
    })
    const missing = missingHeadings(text)
    const unexpected = Array.from(String(text).matchAll(/^##\s+(.+?)\s*$/gm), match => match[1].trim())
      .filter(heading => !SECTION_HEADINGS.some(required => required.toLowerCase() === heading.toLowerCase()))
      .map(section => ({ type: 'unexpected_section', hard: true, section, sentence: '' }))
    return { ...analysis, violations: [...analysis.violations, ...unexpected], missing }
  }

  const writerBudget = Math.min(WRITER_TIMEOUT_MS, deadlineMs - elapsed())
  if (writerBudget <= 0) return deterministic('deadline', { providerUnavailable: true })
  let draft1
  const writerStart = now()
  try {
    meta.model_calls++
    const usage = {}
    draft1 = normaliseThesisMarkdown(String((await call(writerModel, basePrompt, { timeoutMs: writerBudget, label: 'writer', maxOutputTokens: WRITER_MAX_OUTPUT_TOKENS, usage })) ?? '').trim())
    if (usage.outputTokens) {
      meta.writer_output_tokens = usage.outputTokens
      meta.writer_ms_per_100_tokens = Math.round(((now() - writerStart) / usage.outputTokens) * 100)
    }
  } catch (err) {
    noteError(err)
    meta.writer_ms = now() - writerStart
    return deterministic(/timed out/i.test(String(err?.message)) ? 'deadline' : 'writer_failed', { providerUnavailable: true })
  }
  meta.writer_ms = now() - writerStart
  if (!draft1) return deterministic('writer_empty', { providerUnavailable: true })

  const validatorStart = now()
  const first = check(draft1)
  meta.validator_ms = now() - validatorStart
  let criticIssues = []
  if (criticEnabled && elapsed() < CRITIC_BY_MS) {
    try {
      meta.model_calls++
      const raw = await call(criticModel, buildCriticPrompt(draft1, entries), { json: true, timeoutMs: 20_000 })
      criticIssues = parseCriticJson(raw)
    } catch (err) {
      noteError(err)
    }
  }
  meta.critic_issues = criticIssues.length

  let finalCheck = first
  const problems = describeProblems({ violations: first.violations, criticIssues, missing: first.missing })
  const singleHardViolationWithoutCritic = !criticEnabled && first.violations.filter(violation => violation.hard).length === 1
  if ((criticEnabled || singleHardViolationWithoutCritic) && problems.length > 0 && elapsed() < RETRY_BY_MS && deadlineMs - elapsed() > 0) {
    meta.retry_ran = true
    try {
      meta.model_calls++
      const draft2 = (await call(writerModel, buildRetryPrompt(basePrompt, draft1, problems), {
        timeoutMs: Math.min(WRITER_TIMEOUT_MS, deadlineMs - elapsed(), HARD_STOP_MS - elapsed()),
      })).trim()
      if (draft2) {
        const second = check(draft2)
        if (second.missing.length <= first.missing.length) {
          finalCheck = second
        }
      }
    } catch (err) {
      noteError(err)
    }
  }

  meta.hard_violations = finalCheck.violations.filter(v => v.hard).length
  meta.soft_violations = finalCheck.violations.filter(v => !v.hard).length
  if (finalCheck.violations.length || finalCheck.missing.length) {
    console.warn('[thesis] consistency checks failed after one retry; dropping offending sentences and repairing empty sections:', JSON.stringify(finalCheck.violations.map(v => ({ type: v.type, section: v.section, sentence: v.sentence?.slice(0, 180) }))))
    let cleaned = finalCheck.cleaned
    for (const violation of finalCheck.violations) if (violation.sentence) cleaned = cleaned.replace(violation.sentence, '')
    const fallback = buildDeterministicSectorAnalysis(params, { entries })
    const counts = params.analysisContext?.counts ?? { core90d: params.count90d, core12m: params.count365d ?? params.count90d }
    const repaired = repairRequiredThesisSections(cleaned, fallback.thesis, counts)
    meta.fallback = true
    meta.fallback_reason = 'validator_repaired'
    finalCheck = { ...finalCheck, cleaned: repaired, violations: [], missing: [] }
  }
  const guardStart = now()
  const guarded = normaliseThesisMarkdown(applySignalSectionGuard(finalCheck.cleaned, params.signalTier))
  meta.guard_ms = now() - guardStart
  const content = countSectionsWithContent(guarded)
  meta.sections_with_content = content.count
  if (content.count < MIN_SECTIONS_WITH_CONTENT) return deterministic('empty_section_repaired')

  const convertStart = now()
  const converted = citationsToSources(guarded, entries)
  meta.convert_ms = now() - convertStart
  meta.evidence_cited = converted.sources.length
  return { thesis: converted.text, thesis_sources: converted.sources, meta }
}
