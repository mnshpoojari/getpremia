import type { MarketContextResult } from '@/lib/queries/marketContext'
import { buildEvidence, type BackgroundEvidenceInput, type EvidenceDealInput, type EvidenceEntry, type EvidenceStats } from './evidence'
import { aiDisabled, ANALYSE_CALL_TIMEOUT_MS, callAnalysisModel, callModel, criticEnabled, isQuotaError, MODELS, PREMIA_READ_TIMEOUT_MS, THESIS_DEADLINE_MS } from './config'
import { applySignalSectionGuard } from './guard'
import { runThesisPipeline } from './orchestrate'
import { buildSectorOverviewPrompt, getSectorOverview, validateGeneratedSectorOverview } from './sectorOverview.js'
import { currentTimer } from './timing'
import { buildFallbackBriefing, buildSynthesisPrompt } from './synthesisPrompt'
import { finalizeBackgroundBriefing } from './backgroundQuality.js'
import { validateNarrativeCounts } from '../analysis/core.js'

export { applySignalSectionGuard }

// Bounded Gemini call used by the analyse route. The shared wrapper applies the
// per-attempt timeout, exponential backoff, retry cap, and request circuit breaker.
export async function generateContent(prompt: string, model: string = MODELS.premiaRead, label?: string): Promise<string> {
  const timeoutMs = label === 'premia_read' ? PREMIA_READ_TIMEOUT_MS : ANALYSE_CALL_TIMEOUT_MS
  const text = await callAnalysisModel(model, prompt, { label, timeoutMs })
  console.log('[Gemini] analysis call ok, chars:', text.length)
  return text
}

// Relevance owns a single explicit one-second retry in the analyse route; skip
// the general retry policy and request circuit breaker for each individual attempt.
export async function generateRelevanceContent(prompt: string, model: string = MODELS.relevance): Promise<string> {
  return callModel(model, prompt, { label: 'relevance', timeoutMs: ANALYSE_CALL_TIMEOUT_MS, bypassCircuitBreaker: true })
}

export type ThesisParams = {
  userInput: string
  sector: string
  geography: string
  searchTopic?: string
  rawQuery?: string
  subSector?: string
  sectorPrimer?: unknown[]
  consensusState: string
  count30d: number
  count90d: number
  count365d: number
  mediaCount90d: number
  synthesisItems: { title?: string; url?: string; published_date?: string; source?: string }[]
  backgroundSources?: BackgroundEvidenceInput[]
  analysisContext?: {
    classification: { direction: string; strength: string; scope: string; rule: string; scopeLabel: string }
    counts: Record<string, number>
    rules: Record<string, number>
  }
  marketContext: MarketContextResult | null
  signalTier: string
  confidencePercent: number
  sourceCount: number
  activeMonths: number
  expansionDescription: string | null
  sectorOverview?: string
  sectorOverviewAttempted?: boolean
}

export type ThesisSource = {
  n: number
  id: string
  type: string
  source: string | null
  url: string | null
  date: string | null
  text: string
}

export type ThesisMeta = {
  model_calls: number
  retry_ran: boolean
  fallback: boolean
  fallback_reason: string | null
  quota_error: boolean
  evidence_available: number
  evidence_cited: number
  evidence_headline_only: number
  hard_violations: number
  soft_violations: number
  critic_issues: number
  sections_with_content: number
  writer_ms: number
  validator_ms: number
  guard_ms?: number
  convert_ms?: number
  writer_output_tokens?: number | null
  writer_ms_per_100_tokens?: number | null
}

export type ThesisResult = { thesis: string; thesis_sources: ThesisSource[]; meta: ThesisMeta }

export class ThesisSkipped extends Error {
  constructor() {
    super('thesis generation skipped: cache hit')
    this.name = 'ThesisSkipped'
  }
}

// Evidence -> write -> validate -> cleanup, within a 9 s deadline. The critic and retry only run when THESIS_CRITIC_ENABLED=true.
// `proceed` (optional) resolves false when the finished thesis is already cached; the run then stops before the writer.
export async function generateThesis(params: ThesisParams, opts: { critic?: boolean; deadlineAt?: number; proceed?: Promise<boolean> } = {}): Promise<ThesisResult> {
  const startedAt = Date.now()
  let entries: EvidenceEntry[] = []
  let evidenceStats: EvidenceStats | null = null
  let evidenceError: string | null = null
  try {
    const evidence = await buildEvidence({
      thesis: params.userInput,
      sector: params.sector,
      geography: params.geography,
      searchTopic: params.searchTopic,
      dealItems: params.synthesisItems.filter((i): i is EvidenceDealInput => Boolean(i.title && i.url)),
      backgroundSources: params.backgroundSources,
      marketContext: params.marketContext,
      budgetMs: opts.deadlineAt ? Math.max(0, Math.min(3_000, opts.deadlineAt - Date.now() - 6_000)) : undefined,
    })
    entries = evidence.entries
    evidenceStats = evidence.stats
  } catch (err) {
    evidenceError = err instanceof Error ? err.message : String(err)
    console.error('[thesis] evidence failed:', evidenceError)
  }
  const evidenceMs = Date.now() - startedAt
  // A cache hit decided elsewhere stops the run before the writer call, so a hit costs no writer quota.
  if (opts.proceed && !(await opts.proceed)) throw new ThesisSkipped()
  const useCritic = opts.critic ?? criticEnabled()

  const dealEntries = entries.filter(entry => entry.type === 'deal_fact' || entry.type === 'headline_only')
  const sourceEntries = entries.filter(entry => entry.type !== 'deal_fact' && entry.type !== 'headline_only')
  const promptDeals = dealEntries.slice(0, 8).map(entry => {
    const source = params.synthesisItems.find(item => item.url === entry.url || entry.text.includes(item.title ?? '\u0000'))
    return {
      title: source?.title ?? entry.text,
      url: entry.url ?? undefined,
      published_date: entry.date ?? source?.published_date,
      source: entry.source ?? source?.source,
    }
  })
  const citedSourceEntries = sourceEntries.filter(entry => entry.url && entry.source && entry.date).slice(0, 24)
  const promptSources = citedSourceEntries.map(entry => ({
    title: entry.text.slice(0, 300),
    content: entry.text,
    source: entry.source!,
    url: entry.url!,
    date: entry.date!,
  }))
  const citationAliases: Record<string, string> = {}
  dealEntries.forEach((entry, index) => { citationAliases[`D${index + 1}`] = entry.id })
  citedSourceEntries.forEach((entry, index) => { citationAliases[`S${index + 1}`] = entry.id })
  const analysisCounts = params.analysisContext?.counts ?? { core30d: params.count30d, core90d: params.count90d, core12m: params.count365d }
  const analysisRules = params.analysisContext?.rules ?? {}
  const synthesisInput = {
    userInput: params.userInput,
    sector: params.sector,
    geography: params.geography,
    rawQuery: params.rawQuery ?? params.searchTopic,
    subSector: params.subSector,
    consensusState: params.consensusState,
    analysisClassification: params.analysisContext?.classification.direction,
    count30d: analysisCounts.core30d ?? params.count30d,
    count90d: analysisCounts.core90d ?? params.count90d,
    count365d: analysisCounts.core12m ?? params.count365d,
    mediaCount90d: params.mediaCount90d,
    signalTier: params.signalTier,
    synthesisItems: promptDeals,
    backgroundSources: promptSources,
    sectorPrimer: params.sectorPrimer,
    sectorOverview: params.sectorOverview,
    marketContext: params.marketContext,
    analysisCounts,
    analysisRules,
  }
  const writerPrompt = buildSynthesisPrompt(synthesisInput)
  const deterministicBriefing = () => buildFallbackBriefing(synthesisInput)
  const validateDealTape = (text: string) => {
    const match = text.match(/^##\s+What the deal tape says\s*\n([\s\S]*?)(?=^##\s+|^Basis:|$)/im)
    return validateNarrativeCounts(match?.[1] ?? '', analysisCounts, analysisRules, [params.userInput, params.sector, params.geography, params.analysisContext?.classification.scope ?? ''])
  }

  if (!getSectorOverview(params.sector)) {
    params.sectorOverviewAttempted = true
    const remaining = opts.deadlineAt ? opts.deadlineAt - Date.now() - 1_500 : 4_000
    if (!aiDisabled() && remaining > 0) {
      try {
        const generatedOverview = await callModel(MODELS.writer, buildSectorOverviewPrompt(params.sector, params.geography, params.searchTopic), {
          timeoutMs: Math.min(2_000, remaining),
          label: 'sector_overview',
          maxOutputTokens: 220,
        })
        params.sectorOverview = validateGeneratedSectorOverview(generatedOverview) ?? undefined
      } catch {
        // The deterministic neutral overview is used when this small optional call is unavailable.
      }
    }
  }

  const result = await runThesisPipeline({
    params,
    entries,
    writerModel: MODELS.writer,
    retryWriterModel: MODELS.writerRetry,
    criticModel: MODELS.critic,
    call: callModel,
    isQuota: isQuotaError,
    startedAt,
    criticEnabled: useCritic,
    deadlineMs: useCritic ? 56_000 : (opts.deadlineAt ? opts.deadlineAt - startedAt : THESIS_DEADLINE_MS),
    writerPrompt,
    citationAliases,
    validateDealTape,
    deterministicBriefing,
  }) as ThesisResult

  const thinClassification = ['insufficient', 'limited'].includes(String(params.signalTier).toLowerCase()) ||
    ['Insufficient Data', 'Early signal (limited data)'].includes(String(params.analysisContext?.classification?.direction ?? ''))
  result.thesis = finalizeBackgroundBriefing(result.thesis, {
    thin: thinClassification,
    geography: params.geography,
    subject: params.sector,
  })

  const timer = currentTimer()
  console.log('[thesis]', JSON.stringify({
    thesis: params.userInput.slice(0, 80),
    writer_model: MODELS.writer,
    critic_model: useCritic ? MODELS.critic : null,
    ...result.meta,
    evidence_ms: evidenceMs,
    evidence_stats: evidenceStats,
    stages: timer?.summary().stages,
    thinking_tokens: timer?.summary().thinking_tokens,
    evidence_error: evidenceError,
    total_ms: Date.now() - startedAt,
  }))
  return result
}
