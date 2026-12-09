import { applySignalSectionGuard } from './guard.js'
import { repairRequiredThesisSections } from './deterministic.js'
import { normaliseThesisMarkdown, parseSynthesisBriefing } from './format.js'
import { buildFallbackBriefing, buildUnavailableBriefing } from './synthesisPrompt.ts'
import { validateBackgroundBriefing } from './backgroundQuality.js'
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
const MIN_SECTIONS_WITH_CONTENT = 5
const WRITER_MAX_OUTPUT_TOKENS = 2400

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
export async function runThesisPipeline({ params, entries, writerModel, retryWriterModel = writerModel, criticModel, call, isQuota, now = Date.now, startedAt = now(), criticEnabled = true, deadlineMs = HARD_STOP_MS, writerPrompt = '', citationAliases = {}, validateDealTape = text => ({ valid: true, failures: text.split('').filter(() => false) }), deterministicBriefing }) {
  const fallbackPromptInput = {
    userInput: params.userInput ?? params.searchTopic ?? 'the requested sector',
    rawQuery: params.rawQuery ?? params.searchTopic,
    subSector: params.subSector,
    sector: params.sector ?? 'Other',
    geography: params.geography ?? 'not specified',
    consensusState: params.consensusState ?? params.signalTier ?? 'Insufficient Data',
    analysisClassification: params.analysisContext?.classification?.direction,
    count30d: params.analysisContext?.counts?.core30d ?? params.count30d ?? 0,
    count90d: params.analysisContext?.counts?.core90d ?? params.count90d ?? 0,
    count365d: params.analysisContext?.counts?.core12m ?? params.count365d ?? params.count90d ?? 0,
    mediaCount90d: params.mediaCount90d ?? 0,
    signalTier: params.signalTier ?? 'insufficient',
    synthesisItems: entries.filter(entry => entry.type === 'deal_fact' || entry.type === 'headline_only').slice(0, 8).map(entry => ({ title: entry.text, url: entry.url ?? undefined, published_date: entry.date ?? undefined, source: entry.source ?? undefined })),
    backgroundSources: entries.filter(entry => entry.type !== 'deal_fact' && entry.type !== 'headline_only' && entry.url && entry.source && entry.date).slice(0, 24).map(entry => ({ title: entry.text.slice(0, 300), content: entry.text, source: entry.source, url: entry.url, date: entry.date })),
    marketContext: params.marketContext,
    sectorPrimer: params.sectorPrimer,
    analysisCounts: params.analysisContext?.counts,
    analysisRules: params.analysisContext?.rules,
  }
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

  const mapCitations = text => String(text ?? '').replace(/\[(D\d+|S\d+)\]/g, (marker, id) => {
    const evidenceId = citationAliases[id]
    return evidenceId ? `[${evidenceId}]` : ''
  })
  const normaliseDraft = raw => {
    const legacyHeadings = String(raw ?? '').trim()
      .replace(/^##\s+The sector\s*$/gim, '## Market snapshot')
      .replace(/^##\s+What the data says\s*$/gim, '## What the deal tape says')
    const parsed = parseSynthesisBriefing(legacyHeadings)
    return { text: normaliseThesisMarkdown(mapCitations(parsed.text)), parsed: parsed.parsed }
  }
  const tapeCheck = text => {
    const result = validateDealTape(text)
    return result?.valid ? [] : [{ type: 'analysis_counts_validator', hard: true, section: 'What the deal tape says', sentence: '', failures: result?.failures ?? [] }]
  }

  const deterministic = async (reason, { text, providerUnavailable = false } = {}) => {
    console.warn('[thesis] deterministic fallback fired:', reason)
    meta.fallback = true
    meta.fallback_reason = reason
    const unavailableNotice = 'Live background research was unavailable for this request. Retry to load sourced context.'
    const fallbackText = providerUnavailable
      ? buildFallbackBriefing(fallbackPromptInput).replace('**Market snapshot.** ', `**Market snapshot.** ${unavailableNotice}\n\n`)
      : buildUnavailableBriefing(fallbackPromptInput)
    const rawText = text ?? fallbackText
    const parsed = parseSynthesisBriefing(rawText)
    let normalised = normaliseThesisMarkdown(mapCitations(parsed.text))
    const count90d = params.analysisContext?.counts?.core90d ?? params.count90d ?? 0
    const count365d = params.analysisContext?.counts?.core12m ?? params.count365d ?? params.count90d ?? 0
    if (providerUnavailable && count90d === 0 && count365d === 0) {
      normalised = normalised.replace(/^## So what$/m, '## General diligence checklist (not derived from tracked data)')
    }
    const converted = citationsToSources(normalised, entries)
    meta.sections_with_content = parsed.parsed ? MIN_SECTIONS_WITH_CONTENT : 0
    meta.evidence_cited = converted.sources.length
    return { thesis: converted.text, thesis_sources: converted.sources, meta }
  }

  const basePrompt = writerPrompt
  const hasMarketContext = Boolean(params.marketContext && Object.values(params.marketContext).some(value => value && typeof value === 'object' && 'value' in value && value.value != null))
  const grounding = !hasMarketContext
  const entryIds = entries.map(e => e.id)
  const check = text => {
    const normalised = normaliseDraft(text)
    const analysisContext = params.analysisContext ?? {
      classification: { direction: String(params.signalTier).toLowerCase() === 'insufficient' ? 'Insufficient Data' : 'Directional', scope: 'not supplied' },
      counts: { core90d: params.count90d, core12m: params.count365d ?? params.count90d },
      rules: {},
    }
    const analysis = analyseThesis(normalised.text, {
      entryIds,
      signalTier: params.signalTier,
      entries,
      count90d: params.count90d,
      analysisContext,
      scopeNames: [params.sector, params.geography, analysisContext.classification?.scope],
    })
    const missing = missingHeadings(normalised.text)
    const unexpected = Array.from(String(normalised.text).matchAll(/^##\s+(.+?)\s*$/gm), match => match[1].trim())
      .filter(heading => !SECTION_HEADINGS.some(required => required.toLowerCase() === heading.toLowerCase()))
      .map(section => ({ type: 'unexpected_section', hard: true, section, sentence: '' }))
    const dealTapeViolations = tapeCheck(normalised.text)
    const backgroundViolations = validateBackgroundBriefing(normalised.text, { geography: params.geography, subject: params.sector })
    return { ...analysis, cleaned: analysis.cleaned, parsed: normalised.parsed, violations: [...analysis.violations, ...unexpected, ...dealTapeViolations, ...backgroundViolations], missing }
  }

  const writerBudget = Math.min(WRITER_TIMEOUT_MS, deadlineMs - elapsed())
  if (writerBudget <= 0) return deterministic('deadline', { providerUnavailable: true })
  let draft1
  const writerStart = now()
  try {
    meta.model_calls++
    const usage = {}
    draft1 = String((await call(writerModel, basePrompt, { timeoutMs: writerBudget, label: 'writer', maxOutputTokens: WRITER_MAX_OUTPUT_TOKENS, usage, googleSearch: grounding })) ?? '').trim()
    if (usage.outputTokens) {
      meta.writer_output_tokens = usage.outputTokens
      meta.writer_ms_per_100_tokens = Math.round(((now() - writerStart) / usage.outputTokens) * 100)
    }
  } catch (err) {
    noteError(err)
    meta.writer_ms = now() - writerStart
    const remaining = Math.min(deadlineMs - elapsed(), HARD_STOP_MS - elapsed())
    if (remaining > 1_500) {
      try {
        const retryDelay = /429|rate.?limit|quota/i.test(String(err?.message)) ? 500 : 250
        await new Promise(resolve => setTimeout(resolve, Math.min(retryDelay, Math.max(0, remaining - 1_000))))
        meta.model_calls++
        meta.retry_ran = true
        const retryUsage = {}
        draft1 = String((await call(retryWriterModel, basePrompt, { timeoutMs: Math.min(20_000, remaining), label: 'writer_retry', maxOutputTokens: WRITER_MAX_OUTPUT_TOKENS, usage: retryUsage, googleSearch: grounding })) ?? '').trim()
        if (retryUsage.outputTokens) meta.writer_output_tokens = retryUsage.outputTokens
      } catch (retryError) {
        noteError(retryError)
        return deterministic(/timed out/i.test(String(retryError?.message)) ? 'writer_retry_timeout' : 'writer_retry_failed', { providerUnavailable: true })
      }
    } else {
      return deterministic(/timed out/i.test(String(err?.message)) ? 'deadline' : 'writer_failed', { providerUnavailable: true })
    }
  }
  if (meta.retry_ran && !draft1) return deterministic('writer_retry_empty', { providerUnavailable: true })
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
  const countValidationFailed = first.violations.some(violation => violation.type === 'analysis_counts_validator')
  const backgroundQualityFailed = first.violations.some(violation => ['sentence_fragment', 'missing_terminal_period', 'uncited_background_fact', 'insufficient_sourced_participants', 'missing_sourced_multiple'].includes(violation.type))
  if ((criticEnabled || singleHardViolationWithoutCritic || countValidationFailed || backgroundQualityFailed) && problems.length > 0 && elapsed() < RETRY_BY_MS && deadlineMs - elapsed() > 0 && !meta.retry_ran) {
    meta.retry_ran = true
    try {
      meta.model_calls++
      const draft2 = (await call(retryWriterModel, buildRetryPrompt(basePrompt, draft1, problems), {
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
    const fallbackRaw = deterministicBriefing?.() ?? buildFallbackBriefing(fallbackPromptInput)
    const fallbackParsed = parseSynthesisBriefing(String(fallbackRaw))
    const fallback = normaliseThesisMarkdown(mapCitations(fallbackParsed.text))
    const counts = params.analysisContext?.counts ?? { core90d: params.count90d, core12m: params.count365d ?? params.count90d }
    const repaired = repairRequiredThesisSections(cleaned, fallback, counts)
    meta.fallback = true
    meta.fallback_reason = 'validator_repaired'
    console.warn('[thesis] deterministic fallback fired: validator_repaired')
    finalCheck = { ...finalCheck, cleaned: repaired, violations: [], missing: [] }
  }
  const guardStart = now()
  const guarded = normaliseThesisMarkdown(applySignalSectionGuard(finalCheck.cleaned, params.signalTier))
  meta.guard_ms = now() - guardStart
  const content = countSectionsWithContent(guarded)
  meta.sections_with_content = content.count
  if (content.count < MIN_SECTIONS_WITH_CONTENT) return deterministic('empty_section_repaired', { providerUnavailable: true })

  const convertStart = now()
  const converted = citationsToSources(guarded, entries)
  meta.convert_ms = now() - convertStart
  meta.evidence_cited = converted.sources.length
  return { thesis: converted.text, thesis_sources: converted.sources, meta }
}
