import { callModel, MODELS } from '@/lib/thesis/config'
import { getMarketResearch, type MarketResearch } from '../tavilyResearch'

// ── Types ──────────────────────────────────────────────────────────────────────

export type MarketContextField = {
  value: number | null
  source_title?: string | null
  source_name: string | null
  source_url: string | null
  geography_scope?: string | null
  publication_date?: string | null
  segment_scope?: string | null
  scope_match?: 'exact' | 'narrower' | 'unverified' | null
  geography_basis?: 'stated' | 'inferred_source_title' | 'global' | 'wider_region' | null
}

export type MarketContextResult = {
  cagr: MarketContextField & { period: string | null }
  market_size: MarketContextField & { year: number | null }
  ev_revenue: MarketContextField & { context: string | null }
  ev_ebitda: MarketContextField & { context: string | null }
  key_insight: string | null
  key_insight_source?: { source: string; url: string } | null
  research_sources?: { title: string; url: string; source: string; date: string | null; content: string }[]
  candidates?: BenchmarkCandidate[]
  searched?: { sector: string; geography: string; source_count: number; reasons: Record<string, string> }
  conflict_notes?: Record<string, string>
}

export type BenchmarkCandidate = { metric_type: 'market_size'|'cagr'|'ev_revenue'|'ev_ebitda'; value: number; unit: string; stated_geography: string|null; stated_segment: string|null; stated_year: number|null; publication_date: string|null; source_title: string; url: string; accepted: boolean; rejection_reason: string|null }

function publicMarketContext(result: MarketContextResult): MarketContextResult {
  const publicResult = { ...result }
  delete publicResult.candidates
  return publicResult
}

// ── Supabase helpers ───────────────────────────────────────────────────────────

const SUPABASE_URL = process.env.SUPABASE_URL!
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!

function sbHeaders() {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    Prefer: 'resolution=merge-duplicates',
  }
}

async function checkCache(
  sector: string,
  geography: string
): Promise<{ result: MarketContextResult; fetched_at: string } | null> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const params = new URLSearchParams({
    select: 'result,fetched_at',
    sector: `eq.${sector}`,
    geography: `eq.${geography}`,
    fetched_at: `gte.${cutoff}`,
    limit: '1',
  })
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/market_context_cache?${params}`, {
      headers: sbHeaders(),
    })
    if (!res.ok) return null
    const rows = (await res.json()) as { result: MarketContextResult; fetched_at: string }[]
    return rows[0] ?? null
  } catch {
    return null
  }
}

export async function getCachedMarketContextDebug(sector: string, geography: string) {
  const params = new URLSearchParams({ select: 'result,fetched_at', sector: `eq.${sector}`, geography: `eq.${geography}`, order: 'fetched_at.desc', limit: '1' })
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/market_context_cache?${params}`, { headers: sbHeaders(), signal: AbortSignal.timeout(5000) })
    if (!res.ok) return null
    const rows = await res.json() as { result: MarketContextResult; fetched_at: string }[]
    return rows[0] ?? null
  } catch { return null }
}

async function upsertCache(
  sector: string,
  geography: string,
  result: MarketContextResult
): Promise<void> {
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/market_context_cache`, {
      method: 'POST',
      headers: { ...sbHeaders(), Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ sector, geography, result, fetched_at: new Date().toISOString() }),
    })
  } catch {
    // Cache write failure is non-fatal
  }
}

async function logQuery(
  sector: string,
  geography: string,
  cache_hit: boolean,
  result: MarketContextResult | null
): Promise<void> {
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/sector_query_log`, {
      method: 'POST',
      headers: { ...sbHeaders(), Prefer: 'return=minimal' },
      body: JSON.stringify({
        sector,
        geography,
        cache_hit,
        cagr_found: result?.cagr?.value != null,
        market_size_found: result?.market_size?.value != null,
        ev_revenue_found: result?.ev_revenue?.value != null,
        ev_ebitda_found: result?.ev_ebitda?.value != null,
      }),
    })
  } catch {
    // Log failure is non-fatal
  }
}

// ── Source credibility ranking ─────────────────────────────────────────────────

// Lower index = higher credibility
const CREDIBILITY_ORDER = [
  'mordorintelligence.com', 'marketsandmarkets.com', 'grandviewresearch.com',
  'statista.com', 'imarcgroup.com', 'alliedmarketresearch.com',
  'fortunebusinessinsights.com', 'kpmg.com', 'pwc.in', 'pwc.com',
  'ey.com', 'deloitte.com', 'mckinsey.com', 'bcg.com',
  'ft.com', 'bloomberg.com', 'reuters.com', 'wsj.com',
  'economictimes.indiatimes.com', 'livemint.com', 'business-standard.com',
]

function credibilityScore(url: string): number {
  const domain = url.replace(/https?:\/\/(www\.)?/, '').split('/')[0]
  const idx = CREDIBILITY_ORDER.indexOf(domain)
  return idx === -1 ? CREDIBILITY_ORDER.length : idx
}

function bestEstimate<T extends { source_url: string; geography_scope?: string; scope_match?: string; year?: number | null }>(estimates: T[], geography: string, preferYear = false): T | null {
  if (estimates.length === 0) return null
  const scopeScore = (item: T) => item.geography_scope?.toLowerCase() === geography.toLowerCase() ? 0 : item.geography_scope === 'Global' ? 1 : 2
  return [...estimates].sort((a, b) => {
    const geo = scopeScore(a) - scopeScore(b)
    if (geo) return geo
    if (preferYear && Boolean(a.year) !== Boolean(b.year)) return a.year ? -1 : 1
    const segment = Number(a.scope_match === 'unverified') - Number(b.scope_match === 'unverified')
    return segment || credibilityScore(a.source_url) - credibilityScore(b.source_url)
  })[0]
}

// ── Gemini: key insight only ───────────────────────────────────────────────────
// Source URLs come from Tavily extraction — Gemini only writes key_insight.

async function synthesiseKeyInsight(research: MarketResearch): Promise<{ text: string; source: { source: string; url: string } } | null> {
  const sources = research.research_sources.filter(source => source.url && source.content).slice(0, 6)
  if (!sources.length) return null
  const snippetBlock = sources.map((source, index) => `[S${index + 1}] ${source.source} — ${source.title}: ${source.content}`).join('\n\n')
  const prompt = `You are a capital markets analyst. Based only on these retrieved market research snippets about the "${research.market_overview.sector}" sector in "${research.market_overview.geography}", write one sharp sentence about a market dynamic a deal professional should know.

Requirements:
- Every specific statement must be supported by one supplied snippet and end with that snippet's [S#] citation
- Do not add a figure, company, policy, date or market activity claim absent from the cited snippet
- No generic phrases: "significant growth", "driven by adoption", "untapped potential", "robust growth", "substantial expansion"
- One complete sentence only. No preamble.

SNIPPETS:
${snippetBlock}

Return only the sentence.`

  try {
    const text = (await callModel(MODELS.translation, prompt, { label: 'synthesis' })).trim().split('\n')[0]
    const cited = text.match(/\[S(\d+)\]\s*\.?$/i)
    const source = cited ? sources[Number(cited[1]) - 1] : null
    const clean = text.replace(/\s*\[S\d+\]\s*\.?$/i, '').trim()
    return clean.length > 20 && source ? { text: clean, source: { source: source.source, url: source.url } } : null
  } catch {
    return null
  }
}

// ── Assemble final result from extraction layer + Gemini insight ───────────────

async function buildResult(research: MarketResearch): Promise<MarketContextResult | null> {
  const bestCAGR = bestEstimate(research.growth_signals.cagr_estimates, research.market_overview.geography)
  const bestSize = bestEstimate(research.growth_signals.market_size_estimates, research.market_overview.geography, true)
  const val      = research.valuation_context

  const keyInsight = await synthesiseKeyInsight(research)

  return {
    cagr: {
      value:       bestCAGR?.value       ?? null,
      period:      bestCAGR?.period      ?? null,
      source_title: bestCAGR?.source_title ?? null,
      source_name: bestCAGR?.source_name ?? null,
      source_url:  bestCAGR?.source_url  ?? null,
      publication_date: bestCAGR?.source_date ?? null,
      geography_scope: bestCAGR?.geography_scope ?? null,
      segment_scope: bestCAGR?.segment_scope ?? null,
      scope_match: bestCAGR?.scope_match ?? 'unverified',
      geography_basis: bestCAGR?.geography_basis ?? null,
    },
    market_size: {
      value:       bestSize?.value_usd_bn ?? null,
      year:        bestSize?.year         ?? null,
      source_title: bestSize?.source_title ?? null,
      source_name: bestSize?.source_name  ?? null,
      source_url:  bestSize?.source_url   ?? null,
      publication_date: bestSize?.source_date ?? null,
      geography_scope: bestSize?.geography_scope ?? null,
      segment_scope: bestSize?.segment_scope ?? null,
      scope_match: bestSize?.scope_match ?? 'unverified',
      geography_basis: bestSize?.geography_basis ?? null,
    },
    ev_revenue: {
      value:       val.ev_revenue.value,
      context:     val.ev_revenue.value != null ? 'source-reported multiple' : null,
      source_title: val.ev_revenue.source_title,
      source_name: val.ev_revenue.source_name,
      source_url:  val.ev_revenue.source_url,
      geography_scope: val.ev_revenue.geography_scope,
      publication_date: val.ev_revenue.source_date,
      segment_scope: val.ev_revenue.segment_scope,
      scope_match: val.ev_revenue.scope_match,
      geography_basis: val.ev_revenue.geography_basis,
    },
    ev_ebitda: {
      value:       val.ev_ebitda.value,
      context:     val.ev_ebitda.value != null ? 'source-reported multiple' : null,
      source_title: val.ev_ebitda.source_title,
      source_name: val.ev_ebitda.source_name,
      source_url:  val.ev_ebitda.source_url,
      geography_scope: val.ev_ebitda.geography_scope,
      publication_date: val.ev_ebitda.source_date,
      segment_scope: val.ev_ebitda.segment_scope,
      scope_match: val.ev_ebitda.scope_match,
      geography_basis: val.ev_ebitda.geography_basis,
    },
    key_insight: keyInsight?.text ?? null,
    key_insight_source: keyInsight?.source ?? null,
    research_sources: research.research_sources,
  }
}

// ── Public API ─────────────────────────────────────────────────────────────────

export async function getMarketContext(
  sector: string,
  geography: string,
  searchQuery?: string
): Promise<MarketContextResult | null> {
  // Cache under the specific search query when provided, not the broad sector
  // label — "protein" and "Agriculture Tech" should have separate cache entries
  const cacheKey = sector
  try {
    const cached = await checkCache(cacheKey, geography)
    if (cached && Array.isArray(cached.result.candidates)) {
      await logQuery(cacheKey, geography, true, cached.result)
      const withTitles = { ...cached.result }
      for (const field of [withTitles.market_size, withTitles.cagr, withTitles.ev_revenue, withTitles.ev_ebitda]) {
        if (!field.source_title && field.source_url) field.source_title = withTitles.research_sources?.find(source => source.url === field.source_url)?.title ?? null
      }
      const candidateFor = (metric: BenchmarkCandidate['metric_type']) => {
        const accepted = (withTitles.candidates ?? []).filter(candidate => candidate.metric_type === metric && candidate.accepted && candidate.value > 0)
        return accepted.sort((a, b) => {
          const geo = Number(a.stated_geography !== geography) - Number(b.stated_geography !== geography)
          if (geo) return geo
          if (metric === 'market_size' && Boolean(a.stated_year) !== Boolean(b.stated_year)) return a.stated_year ? -1 : 1
          return 0
        })[0]
      }
      const refreshField = (field: MarketContextField, metric: BenchmarkCandidate['metric_type']) => {
        const candidate = candidateFor(metric)
        if (!candidate) return
        Object.assign(field, { value: candidate.value, source_title: candidate.source_title || null, source_name: candidate.source_title || null, source_url: candidate.url || null, geography_scope: candidate.stated_geography, segment_scope: candidate.stated_segment, publication_date: candidate.publication_date, scope_match: candidate.stated_segment ? 'narrower' : 'unverified' })
        if (metric === 'market_size') (field as MarketContextResult['market_size']).year = candidate.stated_year
      }
      refreshField(withTitles.market_size, 'market_size')
      refreshField(withTitles.cagr, 'cagr')
      refreshField(withTitles.ev_revenue, 'ev_revenue')
      refreshField(withTitles.ev_ebitda, 'ev_ebitda')
      await upsertCache(cacheKey, geography, withTitles)
      return publicMarketContext(withTitles)
    }

    // Tavily retrieves, Gemini synthesises
    const research = await getMarketResearch(sector, geography, searchQuery)
    const result   = await buildResult(research)
    if (result) {
      const c: BenchmarkCandidate[] = []
      const add = (metric_type: BenchmarkCandidate['metric_type'], value: number|null, unit: string, title: string|null, url: string|null, geo: string|null, segment: string|null, year: number|null, date: string|null) => {
        if (value == null) return
        const exactGeo = String(geo ?? '').toLowerCase() === geography.toLowerCase() || geo === 'Global'
        const valid = value > 0 && Boolean(title) && Boolean(url) && exactGeo
        c.push({ metric_type, value, unit, stated_geography: geo, stated_segment: segment, stated_year: year, publication_date: date, source_title: title ?? '', url: url ?? '', accepted: valid, rejection_reason: valid ? null : value <= 0 ? 'non_positive_value' : !title ? 'source_title_missing' : !url ? 'source_url_missing' : 'geography_scope_not_qualified' })
      }
      const sourceFor = (url: string|null) => research.research_sources.find(s => s.url === url)
      for (const x of research.growth_signals.market_size_estimates) add('market_size', x.value_usd_bn, 'USD bn', x.source_title, x.source_url, x.geography_scope, x.segment_scope, x.year, x.source_date)
      for (const x of research.growth_signals.cagr_estimates) add('cagr', x.value, '%', x.source_title, x.source_url, x.geography_scope, x.segment_scope, Number(x.period?.match(/\b20\d{2}\b/)?.[0]) || null, x.source_date)
      for (const key of ['ev_revenue','ev_ebitda'] as const) { for (const x of research.valuation_context[`${key}_candidates`]) { const s = sourceFor(x.source_url); add(key, x.value, 'x', x.source_title, x.source_url, x.geography_scope, x.segment_scope, null, x.source_date ?? s?.date ?? null) } }
      result.candidates = c
      const conflictNotes: Record<string, string> = {}
      for (const metric of ['market_size', 'cagr', 'ev_revenue', 'ev_ebitda'] as const) {
        const accepted = c.filter(candidate => candidate.metric_type === metric && candidate.accepted)
        if (accepted.length < 2) continue
        const values = accepted.map(candidate => candidate.value)
        const min = Math.min(...values), max = Math.max(...values)
        if (max / min > 3 && accepted.some(candidate => candidate.stated_year != null && candidate.stated_geography === geography)) conflictNotes[metric] = `Sources disagree; other estimates range from ${min} to ${max}.`
      }
      result.conflict_notes = conflictNotes
      result.searched = { sector: searchQuery ?? sector, geography, source_count: research.research_sources.length, reasons: Object.fromEntries((['market_size','cagr','ev_revenue','ev_ebitda'] as const).map(k => [k, c.some(x => x.metric_type === k && x.accepted) ? 'qualified candidate found' : `${research.research_sources.length} sources found, none gave a qualified ${geography} figure`])) }
      console.info('[benchmarks-candidates]', JSON.stringify({ sector: cacheKey, geography, candidates: c }))
    }

    if (result) {
      await Promise.all([
        upsertCache(cacheKey, geography, result),
        logQuery(cacheKey, geography, false, result),
      ])
    }

    return result ? publicMarketContext(result) : null
  } catch {
    return null
  }
}
