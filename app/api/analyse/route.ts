import { NextRequest, NextResponse } from 'next/server'
import Parser from 'rss-parser'
import { buildFactsOnly } from '@/lib/thesis/validate'
import { generateContent } from '@/lib/thesis'
import { MODELS, getAIStatusNote } from '@/lib/thesis/config'
import { prefetchDealFacts, prefetchSectorResearch } from '@/lib/thesis/evidence'
import { StageTimer, currentTimer, runWithTimer, timed } from '@/lib/thesis/timing'
import { gapDirectionLabel, premiaReadGapContradiction, premiaReadStructureViolation, premiaReadToneViolation, tierWording } from '@/lib/thesis/premiaCheck'
import { getMarketContext } from '@/lib/queries/marketContext'
import { fallbackSectorContext, getSectorContext } from '@/lib/queries/sectorContext'
import { dealExclusionReason, hasDealTransactionPhrase } from '@/lib/dealRules'
import { SIGNAL_THRESHOLDS, activeMonthsInWindow, calculateMomentum, getSignalTier, hasDocumentedPriorPeak, shouldShowDealTrend, shouldShowSignalGap, toPercentages } from '@/lib/signalLogic'
import { ANALYSIS_RULES, classifyAnalysis, parseAnalysisQuery, parentGeography, pluralize, relevanceScore, tagDealScope, validateAnalysis } from '@/lib/analysis/core'

export const maxDuration = 60
export const dynamic = 'force-dynamic'

const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

// ── Helpers ────────────────────────────────────────────────────────────────────

function extractJSON(text: string): Record<string, unknown> {
  const clean = text.trim()
  if (clean.includes('```')) {
    for (const block of clean.split('```')) {
      const stripped = block.replace(/^json\s*/, '').trim()
      try { return JSON.parse(stripped) } catch {}
    }
  }
  return JSON.parse(clean)
}

function nDaysAgo(n: number): Date {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return d
}

function isoDate(d: Date): string {
  return d.toISOString().split('T')[0]
}

// ── Step 1: Parse thesis ───────────────────────────────────────────────────────

async function parseThesis(thesis: string) {
  const detected = parseAnalysisQuery(thesis)
  // Explicit terms from the user's query take precedence over model guesses.
  // The model is only used to classify an unfamiliar term; known geography
  // and sector aliases never get overwritten.
  if (detected.sector !== 'Other' && detected.geography !== 'Other') return detected
  const prompt = `Parse this investment thesis into structured components.
Return ONLY JSON, no explanation.

Thesis: "${thesis}"

{
  "sector": "match to one of: Healthcare IT, Climate Infrastructure, B2B SaaS, Fintech, Consumer Tech, Industrial Tech, Real Estate, Energy, Financial Services, Media & Entertainment, Retail & Consumer, Logistics & Supply Chain, Education Tech, Defence & Aerospace, Agriculture Tech, AI & Data Infrastructure, Robotics, Semiconductors, Cybersecurity, Other",
  "sub_sector": "the specific niche within that sector, as the user stated it — e.g. 'femtech', 'hospital management software', 'buy now pay later'. Use the user's exact words, not a generic label. Leave empty string if the thesis is already at sector level.",
  "geography": "match to one of: United Arab Emirates, United States, India, United Kingdom, Germany, France, Singapore, Southeast Asia, Middle East, Australia, China, Africa, Nigeria, Kenya, South Africa, Latin America, Brazil, Mexico, Colombia, Indonesia, Vietnam, Turkey, Pakistan, Bangladesh, Eastern Europe, Central Asia, Japan, Taiwan, Canada, Saudi Arabia, Other",
  "raw_query": "2-4 words for Google News search — use the sector/product terms only, never investment strategy words like 'roll-ups', 'consolidation', 'vertical integration', 'buyout strategy'. e.g. for 'Healthcare IT roll-ups in the US' → 'healthcare IT'; for 'femtech in the UK' → 'femtech UK'; for 'B2B SaaS Germany' → 'B2B SaaS Germany'"
}`

  const modelParsed = extractJSON(await timed('parse', () => generateContent(prompt, MODELS.parse, 'parse'))) as {
    sector: string
    sub_sector: string
    geography: string
    raw_query: string
  }
  return {
    ...detected,
    sector: detected.sector !== 'Other' ? detected.sector : String(modelParsed.sector || 'Other'),
    geography: detected.geography !== 'Other' ? detected.geography : String(modelParsed.geography || 'Other'),
    sub_sector: detected.sub_sector || modelParsed.sub_sector || '',
    raw_query: detected.raw_query || modelParsed.raw_query || thesis.slice(0, 60),
  }
}

// ── Step 1b: Sector maturity classification ────────────────────────────────────

type Maturity = 'MATURE' | 'EMERGING' | 'NASCENT'

// Hardcoded overrides for unambiguously mature sector/geo combinations.
// Keyed as "sector_lowercase|geo_lowercase". Bypasses Gemini to avoid
// misclassification of well-established markets as EMERGING.
const KNOWN_MATURE: Record<string, string> = {
  'b2b saas|united states': 'US enterprise software has been a mature PE and strategic M&A market since the early 2010s.',
  'fintech|united states': 'US fintech is a deep, consolidated market with decades of deal history.',
  'healthcare it|united states': 'US healthcare IT is a well-established category with consistent institutional deal flow.',
  'financial services|united states': 'US financial services M&A is among the most active and mature deal markets globally.',
  'logistics & supply chain|united states': 'US logistics is a mature, heavily consolidated sector.',
  'real estate|united states': 'US commercial real estate M&A has decades of institutional capital behind it.',
  'energy|united states': 'US energy M&A is a century-old, highly liquid market.',
  'media & entertainment|united states': 'US media M&A is a mature, well-documented sector.',
  'b2b saas|united kingdom': 'UK enterprise software has been an active deal market for over two decades.',
  'financial services|united kingdom': 'UK financial services is one of the deepest M&A markets globally.',
  'fintech|united kingdom': 'UK fintech is a mature, well-capitalised market anchored by London.',
  'b2b saas|germany': 'German Mittelstand software M&A is a mature and active category.',
  'financial services|germany': 'German financial services M&A has deep institutional roots.',
  'energy|middle east': 'Middle East energy is dominated by sovereign capital with decades of transaction history.',
  'financial services|india': 'Indian financial services M&A is a mature and highly active category.',
  'real estate|united kingdom': 'UK commercial real estate is a deep, liquid institutional market.',
}

async function classifyMaturity(thesis: string, sector: string, geography: string): Promise<{ maturity: Maturity; reason: string }> {
  const key = `${sector.toLowerCase()}|${geography.toLowerCase()}`
  if (KNOWN_MATURE[key]) {
    return { maturity: 'MATURE', reason: KNOWN_MATURE[key] }
  }

  const prompt = `You are a senior investment analyst. Classify the maturity of this investment thesis based on your knowledge of how long this sector has been active in this geography, the depth of existing capital deployed, and how consolidated the market is.

Thesis: "${thesis}"
Sector: ${sector}
Geography: ${geography}

Return ONLY JSON:
{
  "maturity": "MATURE" | "EMERGING" | "NASCENT",
  "reason": "one sentence explaining the classification"
}

Guidelines:
- MATURE: sector has been an active deal market in this geography for 10+ years, with large incumbents, established buyer universes, and well-understood valuations. Default to MATURE when in doubt for US, UK, Germany, and Western Europe across most sectors. Examples: B2B SaaS in US, Fintech in US/UK, Healthcare IT in US, Financial Services in US/UK/Germany, Oil & Gas in US/Middle East, Logistics in US, Real Estate in US/UK.
- EMERGING: sector is active and growing but still developing its deal ecosystem in this geography, meaningful but not yet saturated. Examples: SaaS in India/Southeast Asia, Fintech in Africa/Latin America, Healthtech in Middle East.
- NASCENT: genuinely new theme with limited precedent transactions, buyer universe still forming. Examples: AI Infrastructure in MENA, Carbon Credits in LatAm, Agritech in Central Asia.

When the sector is well-established globally (SaaS, Fintech, Healthcare IT, Logistics, Financial Services) and the geography is a developed market (US, UK, Germany, France, Australia, Japan), classify as MATURE unless there is a specific reason it is underdeveloped there.`

  try {
    const parsed = extractJSON(await timed('maturity', () => generateContent(prompt, MODELS.maturity, 'maturity'))) as { maturity: Maturity; reason: string }
    if (['MATURE', 'EMERGING', 'NASCENT'].includes(parsed.maturity)) return parsed
    return { maturity: 'EMERGING', reason: 'Could not classify' }
  } catch {
    return { maturity: 'EMERGING', reason: 'Could not classify' }
  }
}

// ── Step 2: Deal data from Google News RSS ────────────────────────────────────

interface NewsItem {
  title: string
  url: string
  published_date: string
  source: string
  pub: Date
  isLocal?: boolean
  originalTitle?: string  // set after translation; original language title
}

interface LaneItem {
  title: string
  url: string
  published_date: string
  source: string
  tag?: string
}

interface StoredDealRow {
  title: string
  url: string
  source: string | null
  published_date: string | null
  buyer_name: string | null
  target_name: string | null
  is_deal?: boolean | null
  sector: string | null
  geography: string | null
  feed_role: 'deal_source' | 'narrative_source' | 'both' | null
  distinct_source_count?: number | null
}

interface StoredFeedItemRow {
  title: string
  url: string
  source: string | null
  published_date: string | null
  snippet: string | null
  feed_role?: 'deal_source' | 'narrative_source' | 'both' | null
  feed_region?: string | null
  feed_sector?: string | null
  feed_url?: string | null
}

interface FeedHealthRow {
  feed_url: string
  consecutive_failures: number
  region: string | null
  sector: string | null
  feed_role: string | null
}

interface StoredSubThemeRow { url: string; sub_themes?: string[] | null }

async function fetchNewsItems(query: string, locale?: { hl: string; gl: string; ceid: string }): Promise<NewsItem[]> {
  try {
    const parser = new Parser({ timeout: 6000 })
    const { hl = 'en-US', gl = 'US', ceid = 'US:en' } = locale ?? {}
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${hl}&gl=${gl}&ceid=${ceid}`
    const feed = await parser.parseURL(url)
    return feed.items
      .filter(item => item.title && item.link)
      .map(item => {
        const pub = item.pubDate ? new Date(item.pubDate) : new Date()
        return {
          title: item.title!,
          url: item.link!,
          published_date: isoDate(pub),
          source: resolveSourceName(item.creator, item.title ?? '', item.link ?? ''),
          pub,
        }
      })
  } catch {
    return []
  }
}

function extractDomain(url: string): string {
  try { return new URL(url).hostname.replace('www.', '') } catch { return '' }
}

function resolveSourceName(source: string | null | undefined, title: string, url: string): string {
  const label = source?.trim()
  if (label && !/\b(?:google\s?news|news\.google\.com|rss(?: feed)?|unknown source)\b/i.test(label)) return label
  const publisherSuffix = title.match(/\s[-–—]\s([^–—-]{2,80})$/)?.[1]?.trim()
  if (publisherSuffix && !/\b(?:google\s?news|news\.google\.com|rss(?: feed)?|unknown source)\b/i.test(publisherSuffix)) return publisherSuffix
  const domain = extractDomain(url)
  if (/\b(?:google\s?news|news\.google\.com)\b/i.test(label ?? '') || domain === 'news.google.com') return ''
  return domain
}

// Stop words excluded from title similarity comparison
const TITLE_STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'from', 'this', 'have', 'will',
  'its', 'are', 'was', 'been', 'into', 'new', 'over', 'deal', 'company',
])

function isSameStory(a: NewsItem, b: NewsItem): boolean {
  // No time window — the same acquisition can generate coverage for weeks.
  // 4 shared content words is specific enough to identify the same event
  // without merging genuinely different deals.
  const words = (t: string) => new Set(
    t.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/)
      .filter(w => w.length > 3 && !TITLE_STOP_WORDS.has(w))
  )
  const wa = words(a.title)
  const wb = words(b.title)
  const shared = Array.from(wa).filter(w => wb.has(w)).length
  return shared >= 4
}

function deduplicateByContent(items: NewsItem[]): NewsItem[] {
  const kept: NewsItem[] = []
  for (const item of items) {
    if (!kept.some(k => isSameStory(k, item))) kept.push(item)
  }
  return kept
}

async function supabaseRest<T>(path: string): Promise<T> {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error('Supabase service credentials missing')
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    },
    cache: 'no-store',
  })
  if (!res.ok) throw new Error(await res.text())
  return res.json() as Promise<T>
}

function titleMatchesQuery(title: string, snippet: string | null | undefined, rawQuery: string): boolean {
  const text = `${title} ${snippet ?? ''}`.toLowerCase()
  const terms = rawQuery.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter(w => w.length > 3 && !GEO_STOP_TERMS.has(w))
  if (terms.length === 0) return true
  return terms.some(term => text.includes(term))
}

function roleFilterParam(column: string): string {
  return `or=(${column}.eq.deal_source,${column}.eq.both)`
}

function narrativeRoleFilterParam(column: string): string {
  return `or=(${column}.eq.narrative_source,${column}.eq.both)`
}

function isMissingDatabaseColumn(error: unknown): boolean {
  return error instanceof Error && /"code"\s*:\s*"42703"/i.test(error.message)
}

async function getStoredSignalData(sector: string, geography: string, rawQuery: string) {
  const cutoff365 = isoDate(nDaysAgo(365))
  const cutoff90 = isoDate(nDaysAgo(90))
  const cutoff180 = isoDate(nDaysAgo(180))
  const cutoff30 = isoDate(nDaysAgo(30))
  const sectorFilter = sector !== 'Other' ? `&sector=eq.${encodeURIComponent(sector)}` : ''
  const geographyFilter = geography !== 'Other' ? `&geography=eq.${encodeURIComponent(geography)}` : ''
  const regionFilter = geography !== 'Other' ? `&feed_region=eq.${encodeURIComponent(geography)}` : ''

  try {
    let storedDealRows: StoredDealRow[]
    let narrativeRows: StoredFeedItemRow[]
    let unhealthyFeeds: FeedHealthRow[]
    try {
      [storedDealRows, narrativeRows, unhealthyFeeds] = await Promise.all([
        supabaseRest<StoredDealRow[]>(
          `deals?select=title,url,source,published_date,buyer_name,target_name,is_deal,sector,geography,feed_role,distinct_source_count&is_deal=eq.true&published_date=gte.${cutoff365}&${roleFilterParam('feed_role')}${sectorFilter}${geographyFilter}&order=published_date.desc&limit=500`
        ),
        supabaseRest<StoredFeedItemRow[]>(
          `feed_items?select=title,url,source,published_date,snippet,feed_role,feed_region,feed_sector,feed_url&published_date=gte.${cutoff90}&${narrativeRoleFilterParam('feed_role')}${regionFilter}&order=published_date.desc&limit=500`
        ),
        supabaseRest<FeedHealthRow[]>(
          `feed_health?select=feed_url,consecutive_failures,region,sector,feed_role&consecutive_failures=gte.3${geography !== 'Other' ? `&or=(region.eq.${encodeURIComponent(geography)},region.is.null)` : ''}`
        ),
      ])
    } catch (error) {
      if (!isMissingDatabaseColumn(error)) throw error
      console.warn('[Supabase] Using legacy signal columns after a schema mismatch')
      ;[storedDealRows, narrativeRows] = await Promise.all([
        supabaseRest<StoredDealRow[]>(
          `deals?select=title,url,source,published_date,buyer_name,target_name,sector,geography&published_date=gte.${cutoff365}${sectorFilter}${geographyFilter}&order=published_date.desc&limit=500`
        ),
        supabaseRest<StoredFeedItemRow[]>(
          `feed_items?select=title,url,source,published_date&published_date=gte.${cutoff90}&order=published_date.desc&limit=500`
        ),
      ])
      unhealthyFeeds = []
    }
    const dealCandidates = storedDealRows.filter(row =>
      row.is_deal !== false &&
      Boolean(row.buyer_name || row.target_name) &&
      hasDealTransactionPhrase(row.title) &&
      !dealExclusionReason(
        row.title,
        row.source ?? extractDomain(row.url),
        row.source ?? '',
      )
    )
    if (dealCandidates.length > ANALYSIS_RULES.MAX_STORED_RELEVANCE_ITEMS) {
      console.warn('[analysis] stored deal relevance capped', JSON.stringify({ candidates: dealCandidates.length, assessed: ANALYSIS_RULES.MAX_STORED_RELEVANCE_ITEMS }))
    }
    const relevanceCandidates = dealCandidates.slice(0, ANALYSIS_RULES.MAX_STORED_RELEVANCE_ITEMS)
    const storedRelevance = await withTimeout(
      assessRelevanceInChunks(relevanceCandidates.map(row => ({ title: row.title, url: row.url })), rawQuery, sector, geography, rawQuery),
      12_000,
    )
    if (!storedRelevance) return null
    const dealRows = relevanceCandidates.filter(row => {
      const match = storedRelevance.get(row.url) ?? storedRelevance.get(row.title)
      if (!match) return false
      const tags = tagDealScope({ sector, geography, targetSector: match.target_sector, targetGeography: match.target_geography, sectorMatchHint: match.is_sector_match })
      return Boolean(match.is_sector_match && match.is_geography_match && match.confidence >= 0.68 && tags.is_core)
    })

    const relevantNarrative = narrativeRows.filter(item =>
      (sector === 'Other' || !item.feed_sector || item.feed_sector === sector || titleMatchesQuery(item.title, item.snippet, rawQuery)) &&
      titleMatchesQuery(item.title, item.snippet, rawQuery)
    )
    const sourceForDeal = (row: StoredDealRow) =>
      resolveSourceName(row.source, row.title, row.url)

    if (dealRows.length === 0 && relevantNarrative.length === 0) return null

    const monthMap = new Map<string, number>()
    let count30d = 0
    let count90d = 0
    let countPrior90d = 0
    for (const row of dealRows) {
      if (!row.published_date) continue
      const d = new Date(row.published_date)
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      monthMap.set(key, (monthMap.get(key) ?? 0) + 1)
      if (row.published_date >= cutoff90) count90d++
      else if (row.published_date >= cutoff180) countPrior90d++
      if (row.published_date >= cutoff30) count30d++
    }

    const now = new Date()
    const chartData = []
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      chartData.push({
        month: d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
        deal_count: monthMap.get(key) ?? 0,
        partial: i === 11 || i === 0,
      })
    }

    const narrativeSources = new Set(
      relevantNarrative.map(item => resolveSourceName(item.source, item.title, item.url)).filter(Boolean)
    )
    const dealSources = new Set(
      dealRows.flatMap(item => sourceForDeal(item).split(',').map(source => source.trim()).filter(Boolean))
    )
    const mediaCount90d = relevantNarrative.length
    const mediaCount30d = relevantNarrative.filter(
      item => item.published_date && item.published_date >= cutoff30
    ).length
    let subThemeRows: StoredSubThemeRow[] = []
    try {
      subThemeRows = await supabaseRest<StoredSubThemeRow[]>(
        `deal_items?select=url,sub_themes&is_deal=eq.true&published_at=gte.${cutoff365}&order=published_at.desc&limit=500`
      )
    } catch { /* older databases may not have deal tagging enabled yet */ }
    const subThemesByUrl = new Map(subThemeRows.map(row => [row.url, row.sub_themes ?? []]))

    return {
      dealData: {
        chartData,
        dealTapeItems: dealRows
          .filter(item => item.published_date)
          .map(item => ({
            title: item.title,
            url: item.url,
            published_date: item.published_date!,
            source: sourceForDeal(item),
            buyer_name: item.buyer_name,
            target_name: item.target_name,
            target_geography: storedRelevance.get(item.url)?.target_geography ?? item.geography,
            target_sector: storedRelevance.get(item.url)?.target_sector ?? item.sector,
            investor_geography: null,
            sub_themes: subThemesByUrl.get(item.url) ?? [],
          })),
        count30d,
        count90d,
        countPrior90d,
        count365d: dealRows.length,
        evidenceItems: dealRows.slice(0, 5).map(item => ({
          title: item.title,
          url: item.url,
          published_date: item.published_date ?? '',
          source: sourceForDeal(item),
        })),
        synthesisItems: dealRows.slice(0, 15).map(item => ({
          title: item.title,
          url: item.url,
          published_date: item.published_date ?? '',
          source: sourceForDeal(item),
        })),
        buyerItems: dealRows
          .filter(item => item.published_date && item.published_date >= cutoff90)
          .map(item => ({ title: item.title })),
      },
      mediaData: {
        score: mediaCount90d,
        score30d: mediaCount30d,
        uniqueSources: narrativeSources.size,
        sourceNames: Array.from(narrativeSources),
        headlines: relevantNarrative.slice(0, 10).map(item => item.title),
      },
      confidenceMetadata: {
        distinct_deal_source_count: dealSources.size,
        distinct_narrative_source_count: narrativeSources.size,
        source_names: Array.from(new Set([...Array.from(dealSources), ...Array.from(narrativeSources)])),
        feed_health_summary: unhealthyFeeds.map(feed => ({
          feed_url: feed.feed_url,
          consecutive_failures: feed.consecutive_failures,
          region: feed.region,
          sector: feed.sector,
          feed_role: feed.feed_role,
        })),
      },
    }
  } catch (err) {
    console.warn('[Supabase stored signal fallback]', err instanceof Error ? err.message.slice(0, 200) : String(err))
    return null
  }
}

// Geo terms excluded from topic relevance check
const GEO_STOP_TERMS = new Set([
  'india', 'china', 'united', 'states', 'kingdom', 'europe', 'middle',
  'east', 'southeast', 'asia', 'africa', 'japan', 'brazil', 'germany',
  'france', 'australia', 'singapore', 'indonesia', 'thailand', 'vietnam',
  'malaysia', 'saudi', 'arabia', 'emirates', 'north', 'south', 'west',
])

function isTopicRelevant(title: string, rawQuery: string): boolean {
  const t = title.toLowerCase()
  const terms = rawQuery.toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/)
    .filter(w => w.length > 3 && !GEO_STOP_TERMS.has(w))
  if (terms.length === 0) return true
  return terms.every(term => t.includes(term))
}

type ItemRelevanceResult = {
  url: string
  title: string
  is_sector_match: boolean
  is_geography_match: boolean
  confidence: number
  reason: string
  target_geography?: string
  target_sector?: string
}

function heuristicItemRelevance(
  title: string,
  url: string,
  sector: string,
  geography: string,
  rawQuery: string,
  mode: 'deal' | 'mention' = 'deal'
): ItemRelevanceResult {
  const queryTerms = rawQuery.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter(w => w.length > 2 && !GEO_STOP_TERMS.has(w))
  const text = title.toLowerCase()
  const targetText = mode === 'deal' ? inferDealTargetText(title) : null
  const lexical = relevanceScore(title, '', sector, geography)
  const targetLexical = targetText ? relevanceScore(targetText, '', sector, geography) : lexical
  const sectorMatch = sector === 'Other'
    ? (geography !== 'Other' || queryTerms.some(term => text.includes(term)))
    : mode === 'deal' ? Boolean(targetText && targetLexical.sectorHit) : lexical.sectorHit
  const geographyMatch = geography === 'Other'
    ? sector !== 'Other' || Boolean(queryTerms.length)
    : mode === 'deal' ? Boolean(targetText && targetLexical.geoHit) : lexical.geoHit
  const targetSector = sector === 'Other' ? (sectorMatch ? 'Other' : undefined) : sectorMatch ? sector : undefined
  const targetGeography = geography === 'Other' ? (geographyMatch ? 'Global' : undefined) : geographyMatch ? geography : undefined
  const confidence = sectorMatch && geographyMatch ? 0.95 : Math.min(0.65, (sectorMatch ? 0.4 : 0.1) + (geographyMatch ? 0.25 : 0.1))
  return {
    url,
    title,
    is_sector_match: sectorMatch,
    is_geography_match: geographyMatch,
    confidence,
    reason: sectorMatch && geographyMatch
      ? 'Deterministic fallback: the deal target title names both the requested sector and geography.'
      : !sectorMatch
        ? 'Off-sector language or a different business category than the thesis.'
        : 'The deal target could not be tied to the requested geography from its headline.',
    target_sector: targetSector,
    target_geography: targetGeography,
  }
}

function inferDealTargetText(title: string): string | null {
  const patterns = [
    /^(.+?)\s+(?:was\s+)?(?:acquired|bought|purchased)\s+by\b/i,
    /^(.+?)\s+(?:raises?|raised|secures?|secured|closes?|closed)\s+(?:\$|€|£|₹|[\d])/i,
    /^(.+?)\s+(?:raises?|raised|secures?|secured|closes?|closed)\s+(?:a|an|its|new|series|seed|funding|investment)\b/i,
    /\b(?:acquires?|acquired|buys|bought|purchases?|purchased|invests? in|invested in|leads? (?:a )?funding round in)\s+(.+?)(?:\s+for\s+|\s+from\s+|[.,;]|$)/i,
    /\bfunding round for\s+(.+?)(?:\s+from\s+|[.,;]|$)/i,
  ]
  for (const pattern of patterns) {
    const match = title.match(pattern)
    if (match?.[1]?.trim()) return match[1].trim()
  }
  return null
}

async function assessRelevanceBatch(
  items: Array<{ title: string; url: string }>,
  thesis: string,
  sector: string,
  geography: string,
  rawQuery: string,
  mode: 'deal' | 'mention' = 'deal'
): Promise<Map<string, ItemRelevanceResult>> {
  if (items.length === 0) return new Map()

  const prompt = `Assess each item below for relevance to the thesis. Return ONLY JSON with this exact shape:
{"items":[{"key":"<unique item key>","title":"<title>","target_sector":"<target sector or unknown>","target_geography":"<target location, not investor location, or unknown>","is_sector_match":true|false,"is_geography_match":true|false,"confidence":0.0,"reason":"one-line reason"}]}

Rules:
- ${mode === 'deal' ? 'Judge the target company, not the investor/acquirer, for geography and sector.' : 'Judge whether the item itself directly concerns this sector in this geography.'}
- ${mode === 'deal' ? 'Set the geography match false when only the investor is in the requested geography or the target location is unknown.' : 'A passing item must be substantively about the requested geography; a passing reference or unrelated mention is insufficient.'}
- ${mode === 'deal' ? 'Set the sector match false when the target is in an adjacent category or the target sector is unknown.' : 'Set the sector match false when the article is about an adjacent category or only mentions the sector incidentally.'}
- One-line reason must be brief and specific.
- Keep the output valid JSON only.

Thesis: ${thesis}
Sector: ${sector}
Geography: ${geography}
Raw query: ${rawQuery}

Items:
${JSON.stringify(items.map((item, index) => ({ key: item.url || String(index), ...item })), null, 2)}`

  try {
    const raw = (await timed('relevance', () => generateContent(prompt, MODELS.relevance, 'relevance'))).trim()
    const parsed = JSON.parse(raw.includes('```') ? raw.split('```').find(block => block.trim().startsWith('{') || block.trim().startsWith('[')) ?? raw : raw) as { items?: Array<{ key: string; title: string; is_sector_match?: boolean; is_geography_match?: boolean; target_geography?: string; target_sector?: string; confidence?: number; reason?: string }> }
    const result = new Map<string, ItemRelevanceResult>()
    for (const item of parsed.items ?? []) {
      const key = item.key || item.title
      if (!key) continue
      const relevance = {
        url: key,
        title: item.title ?? '',
        is_sector_match: Boolean(item.is_sector_match),
        is_geography_match: Boolean(item.is_geography_match),
        confidence: Number(item.confidence ?? 0),
        reason: item.reason ?? 'No structured reason returned.',
        target_geography: item.target_geography,
        target_sector: item.target_sector,
      }
      result.set(key, relevance)
    }
    return result
  } catch {
    console.warn('[relevance] model unavailable; applying conservative title-only relevance checks')
    return new Map(items.map(item => [item.url || item.title, heuristicItemRelevance(item.title, item.url || item.title, sector, geography, rawQuery, mode)]))
  }
}

async function assessRelevanceInChunks(
  items: Array<{ title: string; url: string }>, thesis: string, sector: string, geography: string, rawQuery: string,
): Promise<Map<string, ItemRelevanceResult>> {
  const result = new Map<string, ItemRelevanceResult>()
  const { RELEVANCE_BATCH_SIZE, RELEVANCE_BATCH_CONCURRENCY } = ANALYSIS_RULES
  const chunks = Array.from({ length: Math.ceil(items.length / RELEVANCE_BATCH_SIZE) }, (_, index) => items.slice(index * RELEVANCE_BATCH_SIZE, (index + 1) * RELEVANCE_BATCH_SIZE))
  for (let index = 0; index < chunks.length; index += RELEVANCE_BATCH_CONCURRENCY) {
    const batch = await Promise.all(chunks.slice(index, index + RELEVANCE_BATCH_CONCURRENCY).map(chunk => assessRelevanceBatch(chunk, thesis, sector, geography, rawQuery)))
    for (const map of batch) for (const [key, value] of map) result.set(key, value)
  }
  return result
}

const GEO_ALIASES: Record<string, string[]> = {
  'United Arab Emirates': ['united arab emirates', 'uae', 'emirates', 'dubai', 'abu dhabi'],
  'Taiwan': ['taiwan', 'taiwanese'], 'Canada': ['canada', 'canadian'],
  'Saudi Arabia': ['saudi arabia', 'saudi', 'ksa'], 'Singapore': ['singapore', 'singaporean'],
  'Israel': ['israel', 'israeli'], 'Qatar': ['qatar', 'qatari'],
  'United States': ['us', 'u.s.', 'united states', 'america', 'american'],
  'India': ['india', 'indian'],
  'United Kingdom': ['uk', 'u.k.', 'britain', 'british', 'england'],
  'Germany': ['germany', 'german'],
  'France': ['france', 'french'],
  'Southeast Asia': ['southeast asia', 'sea', 'asean', 'singapore', 'indonesia', 'thailand', 'vietnam', 'malaysia', 'philippines'],
  'Middle East': ['middle east', 'mena', 'gulf', 'uae', 'dubai', 'abu dhabi', 'emirates', 'gcc', 'saudi', 'qatar', 'kuwait', 'bahrain', 'oman'],
  'Asia Pacific': ['asia pacific', 'apac', 'india', 'china', 'japan', 'taiwan', 'south korea', 'australia', 'new zealand', 'singapore', 'indonesia', 'vietnam', 'thailand', 'malaysia', 'philippines'],
  'North America': ['north america', 'united states', 'usa', 'us', 'canada', 'mexico'],
  'Europe': ['europe', 'united kingdom', 'uk', 'germany', 'france', 'ireland', 'spain', 'italy', 'netherlands', 'sweden', 'switzerland', 'poland'],
  'Australia': ['australia', 'australian'],
  'China': ['china', 'chinese'],
  // Emerging / frontier
  'Africa': ['africa', 'african', 'nigeria', 'nigerian', 'kenya', 'kenyan', 'south africa', 'ghana', 'ethiopia', 'tanzania', 'egypt', 'morocc'],
  'Latin America': ['latin america', 'latam', 'brazil', 'brazilian', 'mexico', 'mexican', 'colombia', 'colombia', 'chile', 'chilean', 'peru', 'argentina', 'argentinian'],
  'Turkey': ['turkey', 'turkish', 'türkiye'],
  'Pakistan': ['pakistan', 'pakistani'],
  'Bangladesh': ['bangladesh', 'bangladeshi'],
  'Eastern Europe': ['eastern europe', 'poland', 'polish', 'romania', 'romanian', 'czech', 'hungary', 'hungarian', 'ukraine', 'ukrainian', 'bulgaria'],
  'Central Asia': ['central asia', 'kazakhstan', 'uzbekistan', 'azerbaij'],
  'Nigeria': ['nigeria', 'nigerian', 'lagos', 'abuja'],
  'Kenya': ['kenya', 'kenyan', 'nairobi'],
  'South Africa': ['south africa', 'south african', 'johannesburg', 'cape town'],
  'Indonesia': ['indonesia', 'indonesian', 'jakarta'],
  'Vietnam': ['vietnam', 'vietnamese', 'hanoi', 'ho chi minh'],
  'Brazil': ['brazil', 'brazilian', 'são paulo', 'sao paulo'],
  'Mexico': ['mexico', 'mexican'],
}

// Non-English Google News locales — keyed by geography name.
// Items fetched with these locales are tagged isLocal=true and translated before filtering.
const LOCALE_MAP: Record<string, { hl: string; gl: string; ceid: string }[]> = {
  'Japan':          [{ hl: 'ja',    gl: 'JP', ceid: 'JP:ja'       }],
  'Germany':        [{ hl: 'de',    gl: 'DE', ceid: 'DE:de'       }],
  'France':         [{ hl: 'fr',    gl: 'FR', ceid: 'FR:fr'       }],
  'Brazil':         [{ hl: 'pt-BR', gl: 'BR', ceid: 'BR:pt-BR'    }],
  'Mexico':         [{ hl: 'es',    gl: 'MX', ceid: 'MX:es'       }],
  'Colombia':       [{ hl: 'es',    gl: 'CO', ceid: 'CO:es'       }],
  'Indonesia':      [{ hl: 'id',    gl: 'ID', ceid: 'ID:id'       }],
  'Vietnam':        [{ hl: 'vi',    gl: 'VN', ceid: 'VN:vi'       }],
  'Turkey':         [{ hl: 'tr',    gl: 'TR', ceid: 'TR:tr'       }],
  'China':          [{ hl: 'zh-CN', gl: 'CN', ceid: 'CN:zh-Hans'  }],
  'Middle East':    [{ hl: 'ar',    gl: 'SA', ceid: 'SA:ar'       }],
  'Eastern Europe': [{ hl: 'pl',    gl: 'PL', ceid: 'PL:pl'       },
                     { hl: 'ro',    gl: 'RO', ceid: 'RO:ro'       }],
  'Central Asia':   [{ hl: 'ru',    gl: 'KZ', ceid: 'KZ:ru'       }],
  'Bangladesh':     [{ hl: 'bn',    gl: 'BD', ceid: 'BD:bn'       }],
  'Southeast Asia': [{ hl: 'th',    gl: 'TH', ceid: 'TH:th'       }],
}

// Translate local-language titles to English in a single Gemini batch call.
// Mutates items in place: sets item.title = translated, item.originalTitle = original.
async function translateTitles(items: NewsItem[]): Promise<void> {
  const localItems = items.filter(i => i.isLocal)
  if (localItems.length === 0) return

  const titles = localItems.map(i => i.title)
  const prompt = `Translate these news headlines to English. Return ONLY a JSON array of strings, same count and order. Preserve company names, brand names, and proper nouns exactly. If a headline is already in English, return it unchanged.

Headlines: ${JSON.stringify(titles)}`

  try {
    const raw = (await timed('translate', () => generateContent(prompt, MODELS.translation, 'translation'))).trim()
    const cleaned = raw.includes('```') ? raw.split('```')[1].replace(/^json\s*/, '').trim() : raw
    const translated = JSON.parse(cleaned) as string[]
    if (Array.isArray(translated) && translated.length === localItems.length) {
      localItems.forEach((item, idx) => {
        if (translated[idx] && translated[idx] !== item.title) {
          item.originalTitle = item.title
          item.title = translated[idx]
        }
      })
    }
  } catch {
    // Translation failed — local items keep original titles; English filters will drop most of them
  }
}

function isDealArticle(
  title: string,
  geography?: string,
  rawQuery?: string,
  isLocal?: boolean,
  url?: string,
  topicQueries?: string[],
  geographyAliases?: string[],
): boolean {
  const t = title.toLowerCase()
  const domain = url ? extractDomain(url) : ''
  if (dealExclusionReason(title, domain)) return false
  const hasTransaction = hasDealTransactionPhrase(title)
  const hasQualifiedAcquisition = /\b(?:acquisition of|completes? (?:the )?acquisition)\b/i.test(title)
  const hasNamedCompany = /\b[A-Z][A-Za-z0-9&.'’-]{1,}\b/.test(title.replace(/\b(?:India|China|United|States|Kingdom|Europe|Asia|Africa|Japan|Brazil|Germany|France|Australia|Singapore|Indonesia|Thailand|Vietnam|Malaysia|Saudi|Arabia|Emirates|Top|Market|Software|SaaS|B2B)\b/g, ''))
  if (!hasTransaction && !hasQualifiedAcquisition) return false
  if (!hasNamedCompany) return false
  if (/\b(?:raises?|raised|secures?|secured)\b/i.test(title) &&
      !/\b(?:raises?|raised|secures?|secured)\s+(?:(?:us|usd)\s*)?(?:[$€£]\s*)?\d[\d,.]*(?:\s*(?:billion|bn|million|mn|thousand|k|m|b)\b)?|\bseries\s+[abc]\b|\bfunding\b/i.test(title)) return false
  if (topicQueries?.length) {
    if (!topicQueries.some(query => isTopicRelevant(title, query))) return false
  } else if (rawQuery && !isTopicRelevant(title, rawQuery)) return false
  if (geography && geography !== 'Other') {
    const aliases = geographyAliases ?? GEO_ALIASES[geography] ?? [geography.toLowerCase()]
    if (!aliases.some(a => t.includes(a))) return false
  }
  return true
}

function getExpandedQueryTerms(rawQuery: string, sector: string, geography: string) {
  const normalized = `${sector} ${rawQuery}`.toLowerCase()
  const sectorTerms = normalized.includes('financial service') || normalized.includes('finance')
    ? ['financial services', 'banking', 'wealth management', 'payments', 'asset management', 'insurance']
    : normalized.includes('defence') || normalized.includes('defense') || normalized.includes('aerospace')
      ? ['defence', 'defense', 'aerospace', 'military', 'drone', 'naval']
      : [rawQuery]
  const geographyTerms = geography === 'Middle East'
    ? ['Middle East', 'UAE', 'Dubai', 'Abu Dhabi', 'GCC']
    : geography === 'Other' ? [''] : [geography]
  return {
    topics: Array.from(new Set(sectorTerms)),
    geographies: Array.from(new Set(geographyTerms.filter(Boolean))),
  }
}

async function getDealData(geography: string, rawQuery: string, expansion?: { sector: string }, thesis?: string) {
  const cutoff365 = nDaysAgo(365)
  const cutoff90 = nDaysAgo(90)
  const cutoff180 = nDaysAgo(180)
  const cutoff30 = nDaysAgo(30)

  const expandedTerms = expansion
    ? getExpandedQueryTerms(rawQuery, expansion.sector, geography)
    : { topics: [rawQuery], geographies: geography === 'Other' ? [''] : [geography] }
  const geoAliases = geography !== 'Other'
    ? Array.from(new Set([...(GEO_ALIASES[geography] ?? [geography.toLowerCase()]), ...(expansion ? ['dubai', 'abu dhabi', 'emirates', 'gcc'] : [])]))
    : null
  const queryPairs = expansion
    ? expandedTerms.topics.slice(0, 6).map((topic, index) => ({
        topic,
        geo: expandedTerms.geographies[index % expandedTerms.geographies.length],
      }))
    : [{ topic: expandedTerms.topics[0], geo: expandedTerms.geographies[0] }]
  const englishQueries = queryPairs.flatMap(({ topic, geo }) => {
    const geoClause = geo ? ` "${geo}"` : ''
    return [
      `${topic}${geoClause} acquires OR acquired OR merger OR "takes stake" OR buyout OR "roll-up"`,
      `${topic}${geoClause} raises OR "funding round" OR "series a" OR "series b" OR "series c" OR "growth equity"`,
      `${topic}${geoClause} "joint venture" OR "strategic investment" OR "equity stake" OR "strategic partnership"`,
      `${topic}${geoClause} "seed round" OR "venture capital" OR "backs" OR "secures funding"`,
    ]
  })

  // Local-language queries — no geo clause; locale params handle geography
  const locales = LOCALE_MAP[geography] ?? []
  const localTopics = expansion ? expandedTerms.topics.slice(0, 3) : [rawQuery]
  const localQueries: Array<{ query: string; locale: { hl: string; gl: string; ceid: string } }> =
    locales.flatMap(locale => localTopics.flatMap(topic => [
      { query: `${topic} acquisition OR merger OR funding`, locale },
      { query: `${topic} investment OR stake OR "series"`, locale },
    ]))

  // Fetch English and local-language results in parallel
  const [englishBatches, localBatches] = await Promise.all([
    Promise.all(englishQueries.map(eq => fetchNewsItems(eq))),
    Promise.all(localQueries.map(({ query, locale }) => fetchNewsItems(query, locale))),
  ])

  const seenUrls = new Set<string>()
  const rawItems: NewsItem[] = []

  // Process English batches — apply geo cross-contamination + topic filters immediately
  for (const batch of englishBatches) {
    for (const item of batch) {
      if (seenUrls.has(item.url) || item.pub < cutoff365) continue
      if (geoAliases) {
        const t = item.title.toLowerCase()
        const hasGeo = geoAliases.some(a => t.includes(a))
        const otherGeos = ['india', 'china', 'uk', 'germany', 'france', 'australia', 'singapore', 'uae', 'saudi']
          .filter(g => !geoAliases.includes(g))
        const hasOtherGeo = otherGeos.some(g => t.includes(g))
        if (hasOtherGeo && !hasGeo) continue
      }
      if (!expandedTerms.topics.some(topic => isTopicRelevant(item.title, topic))) continue
      seenUrls.add(item.url)
      rawItems.push(item)
    }
  }

  // Process local batches — defer filtering until after translation
  for (const batch of localBatches) {
    for (const item of batch) {
      if (seenUrls.has(item.url) || item.pub < cutoff365) continue
      item.isLocal = true
      seenUrls.add(item.url)
      rawItems.push(item)
    }
  }

  // Translate all local titles in one Gemini batch call, then filter
  await translateTitles(rawItems)
  const filteredItems = rawItems.filter(item =>
    !item.isLocal || expandedTerms.topics.some(topic => isTopicRelevant(item.title, topic))
  )

  // Deduplicate same story reported by multiple outlets (≥4 shared content words)
  const items = deduplicateByContent(filteredItems)
  const sorted = [...items].sort((a, b) => b.pub.getTime() - a.pub.getTime())
  const dealItems = sorted.filter(item =>
    isDealArticle(item.title, geography, rawQuery, item.isLocal, item.url, expandedTerms.topics, geoAliases ?? undefined)
  )
  const relevanceMap = await withTimeout(assessRelevanceInChunks(
    dealItems.map(item => ({ title: item.title, url: item.url })),
    thesis ?? rawQuery,
    expansion?.sector ?? 'Other',
    geography,
    rawQuery,
  ), 9_000) ?? new Map<string, ItemRelevanceResult>()
  const relevantDealItems = dealItems.filter(item => {
    const match = relevanceMap.get(item.url) ?? relevanceMap.get(item.title)
    if (!match) return false
    const tags = tagDealScope({ sector: expansion?.sector ?? 'Other', geography, targetSector: match.target_sector, targetGeography: match.target_geography, sectorMatchHint: match.is_sector_match })
    return match.is_sector_match && match.is_geography_match && match.confidence >= 0.68 && tags.is_core
  })

  const monthMap = new Map<string, number>()
  let count30d = 0
  let count90d = 0
  let countPrior90d = 0

  for (const item of relevantDealItems) {
    const d = item.pub
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    monthMap.set(key, (monthMap.get(key) ?? 0) + 1)
    if (item.pub >= cutoff90) count90d++
    else if (item.pub >= cutoff180) countPrior90d++
    if (item.pub >= cutoff30) count30d++
  }

  const now = new Date()
  const chartData = []
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    chartData.push({
      month: d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
      deal_count: monthMap.get(key) ?? 0,
      partial: i === 11 || i === 0,
    })
  }

  // Evidence links: geo + topic filtered; local items skip the geo-alias-in-title check
  const evidenceItems = relevantDealItems
    .slice(0, 5)
    .map(item => ({
      title: item.title,
      url: item.url,
      published_date: item.published_date,
      source: item.source,
      isTranslated: !!item.originalTitle,
    }))

  // Synthesis context: all items for Gemini to reason from (includes translated local articles)
  const synthesisItems = relevantDealItems.slice(0, 15).map(item => ({
    title: item.title,
    url: item.url,
    published_date: item.published_date,
    source: item.source,
  }))
  const buyerItems = relevantDealItems
    .filter(item => item.pub >= cutoff90)
    .map(item => ({ title: item.title }))
  const dealTapeItems = relevantDealItems.map(item => ({
    title: item.title,
    url: item.url,
    published_date: item.published_date,
    source: item.source,
    target_geography: relevanceMap.get(item.url)?.target_geography ?? null,
    target_sector: relevanceMap.get(item.url)?.target_sector ?? null,
    investor_geography: null,
  }))

  return {
    chartData,
    dealTapeItems,
    evidenceItems,
    synthesisItems,
    buyerItems,
    count30d,
    count90d,
    countPrior90d,
    count365d: relevantDealItems.length,
  }
}

function emptyDealData(): Awaited<ReturnType<typeof getDealData>> {
  const chartData = Array.from({ length: 12 }, (_, index) => {
    const date = new Date()
    date.setMonth(date.getMonth() - (11 - index))
    return { month: date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }), deal_count: 0, partial: index === 0 || index === 11 }
  })
  return { chartData, dealTapeItems: [], evidenceItems: [], synthesisItems: [], buyerItems: [], count30d: 0, count90d: 0, countPrior90d: 0, count365d: 0 }
}

// ── Step 3: Media mention count ────────────────────────────────────────────────

const HEADLINE_KEYWORDS_GLOBAL = [
  // Deal activity
  'acquires', 'acquisition', 'raises', 'funding',
  'investment', 'stake', 'merger', 'buyout', 'expands',
  'expansion', 'joint venture', 'capital', 'ipo',
  'valuation', 'series', 'round', 'deal', 'backed',
  'launches', 'enters', 'market entry', 'partnership',
  'invested', 'closed', 'transaction', 'buys', 'sells',
  'sale', 'purchase', 'offer', 'bid', 'agreed',
  // Corporate structure
  'spins off', 'spin-off', 'divests', 'divestiture',
  'carve-out', 'demerger', 'restructures', 'consolidates',
  'takeover', 'acqui-hire', 'strategic review',
  'goes private', 'take private', 'management buyout',
  'leveraged buyout', 'recapitalisation',
  // Finance language — global
  'private equity', 'venture capital', 'angel',
  'seed round', 'pre-ipo', 'growth equity',
  'sovereign wealth', 'family office', 'hedge fund',
  'asset management', 'fund raises', 'fund closes',
  'listed', 'delisted', 'stock exchange',
  'public offering', 'secondary offering',
  // Growth signals
  'franchises', 'licences', 'scales', 'new facility',
  'plant', 'factory', 'manufacturing unit',
  'distribution agreement', 'supply agreement',
  'capacity expansion', 'greenfield', 'brownfield',
  // Distress signals
  'insolvency', 'liquidation', 'administration',
  'debt restructuring', 'defaults', 'write-off',
  'resolution', 'stressed asset', 'receivership',
  'bankruptcy', 'chapter 11', 'creditor',
  // Market entry — global
  'enters market', 'market entry', 'sets up',
  'establishes', 'opens operations', 'expands into',
  'launches in', 'debut',
  // Regulatory and institutional — global
  'antitrust', 'regulatory approval', 'clearance',
  'government backed', 'state owned', 'sovereign',
  'competition authority', 'approved by',
]

const HEADLINE_KEYWORDS_INDIA = [
  'crore', 'lakh', 'sebi', 'nse', 'bse',
  'qip', 'ncd', 'rights issue', 'promoter stake',
  'nclt', 'dpiit', 'cci', 'pli scheme',
  'fdi approval',
]

async function getMediaMentionCount(rawQuery: string, geography: string, sector = 'Other', thesis?: string): Promise<{
  score: number
  score30d: number
  uniqueSources: number
  sourceNames: string[]
  headlines: string[]
}> {
  const HEADLINE_KEYWORDS = geography === 'India'
    ? [...HEADLINE_KEYWORDS_GLOBAL, ...HEADLINE_KEYWORDS_INDIA]
    : HEADLINE_KEYWORDS_GLOBAL

  try {
    const baseQuery = `${rawQuery} M&A acquisition investment`
    const feedQueries = geography === 'India' ? [
      baseQuery,
      `${rawQuery} site:moneycontrol.com`,
      `${rawQuery} site:livemint.com`,
      `${rawQuery} site:economictimes.indiatimes.com`,
      `${rawQuery} site:business-standard.com`,
    ] : [baseQuery]
    const laneResults = await Promise.all(feedQueries.map(query => fetchGoogleLane(query)))
    const combined = dedupeLaneItems(laneResults.flat())
    const cutoff = nDaysAgo(90)
    const cutoff30 = nDaysAgo(30)
    const eligibleItems: { title: string; link: string; pubDate: string; creator: string; guid: string; contentSnippet: string }[] = combined.filter(item => new Date(item.published_date) >= cutoff).map(item => ({
      title: item.title, link: item.url, pubDate: item.published_date, creator: item.source, guid: item.url, contentSnippet: item.title,
    }))
    const relevanceMap = await assessRelevanceBatch(
      eligibleItems.map(item => ({ title: item.title ?? '', url: item.link ?? item.guid ?? item.title ?? '' })),
      thesis ?? rawQuery,
      sector,
      geography,
      rawQuery,
      'mention',
    )

    const relevantItems = eligibleItems.filter(item => {
      const key = item.link ?? item.guid ?? item.title ?? ''
      const match = relevanceMap.get(key) ?? relevanceMap.get(item.title ?? '')
      if (!match) return false
      return match.is_sector_match && match.is_geography_match && match.confidence >= 0.68
    })

    // Google News RSS links all route through news.google.com — use item.creator
    // (publisher name) for deduplication; fall back to domain only if unavailable
    const sources = new Set<string>()
    const sources30d = new Set<string>()
    let score = 0
    let score30d = 0
    for (const item of relevantItems) {
      const sourceKey = resolveSourceName(item.creator, item.title ?? '', item.link ?? '')
      if (sourceKey) sources.add(sourceKey)
      score += 1
      if (new Date(item.pubDate ?? 0) >= cutoff30) {
        if (sourceKey) sources30d.add(sourceKey)
        score30d += 1
      }
    }
    const uniqueSources = sources.size

    // Collect up to 10 financially-relevant headlines, fully case-insensitive
    const headlines = relevantItems
      .filter(item => {
        const text = ((item.title ?? '') + ' ' + (item.contentSnippet ?? '')).toLowerCase()
        return HEADLINE_KEYWORDS.some(k => text.includes(k.toLowerCase()))
      })
      .slice(0, 10)
      .map(item => item.title ?? '')
      .filter(Boolean)

    return { score, score30d, uniqueSources, sourceNames: Array.from(sources), headlines }
  } catch {
    return { score: 0, score30d: 0, uniqueSources: 0, sourceNames: [], headlines: [] }
  }
}

async function fetchGoogleLane(query: string, tag?: string): Promise<LaneItem[]> {
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`
    const response = await fetch(url, { next: { revalidate: 21_600 }, signal: AbortSignal.timeout(6_000) })
    if (!response.ok) return []
    const parser = new Parser()
    const feed = await parser.parseString(await response.text())
    const cutoff = nDaysAgo(90).getTime()
    return feed.items.flatMap(item => {
      const date = item.pubDate ? new Date(item.pubDate) : null
      if (!item.link || !date || Number.isNaN(date.getTime()) || date.getTime() < cutoff) return []
      return [{ title: item.title ?? '', url: item.link, published_date: date.toISOString(), source: resolveSourceName(item.creator, item.title ?? '', item.link) || 'Google News RSS', tag }]
    }).filter(item => item.title)
  } catch {
    return []
  }
}

async function fetchPibPolicyFeed(rawQuery: string): Promise<LaneItem[]> {
  try {
    const response = await fetch('https://pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=1', {
      next: { revalidate: 21_600 }, signal: AbortSignal.timeout(6_000),
    })
    if (!response.ok) return []
    const feed = await new Parser().parseString(await response.text())
    const cutoff = nDaysAgo(90).getTime()
    const terms = rawQuery.toLowerCase().split(/\s+/).filter(word => word.length > 3)
    return feed.items.flatMap(item => {
      const date = item.pubDate ? new Date(item.pubDate) : null
      const title = item.title ?? ''
      const text = `${title} ${item.contentSnippet ?? ''}`.toLowerCase()
      if (!item.link || !date || Number.isNaN(date.getTime()) || date.getTime() < cutoff) return []
      if (!/defen[cs]e|aerospace|military|armed forces|procurement|indigen|iDEX|budget|FDI/i.test(text)) return []
      if (terms.length && !terms.some(term => text.includes(term)) && !/defen[cs]e|aerospace|military|armed forces|iDEX/i.test(text)) return []
      return [{ title, url: item.link, published_date: date.toISOString(), source: 'Press Information Bureau' }]
    })
  } catch { return [] }
}

async function getPublicResearchLanes(rawQuery: string, geography: string) {
  if (geography !== 'India') return { policyItems: [] as LaneItem[], filingItems: [] as LaneItem[], startupItems: [] as LaneItem[] }
  const policyQuery = `site:pib.gov.in OR site:mod.gov.in OR site:ddpmod.gov.in ${rawQuery} (defence OR defense OR aerospace OR procurement OR indigenisation OR budget OR FDI OR iDEX)`
  const filingQuery = `(site:nseindia.com OR site:bseindia.com OR site:nsearchives.nseindia.com) ${rawQuery} (order win OR acquisition OR fundraise OR capacity expansion OR corporate announcement)`
  const startupQuery = `(site:entrackr.com OR site:inc42.com OR site:yourstory.com) ${rawQuery} (funding OR raises OR investment OR acquisition)`
  const [policyNews, pib, filings, startup, nseFilings] = await Promise.all([
    fetchGoogleLane(policyQuery), fetchPibPolicyFeed(rawQuery), fetchGoogleLane(filingQuery, 'Filing'), fetchGoogleLane(startupQuery),
    (async () => {
      try {
        const response = await fetch('https://archives.nseindia.com/content/RSS/Online_announcements.xml', { next: { revalidate: 21_600 }, signal: AbortSignal.timeout(6_000) })
        if (!response.ok) return [] as LaneItem[]
        const feed = await new Parser().parseString(await response.text())
        const cutoff = nDaysAgo(90).getTime()
        const terms = rawQuery.toLowerCase().split(/\s+/).filter(word => word.length > 3)
        return feed.items.flatMap(item => {
          const date = item.pubDate ? new Date(item.pubDate) : null
          const title = item.title ?? ''
          if (!item.link || !date || Number.isNaN(date.getTime()) || date.getTime() < cutoff) return []
          if (terms.length && !terms.some(term => title.toLowerCase().includes(term))) return []
          return [{ title, url: item.link, published_date: date.toISOString(), source: 'NSE Corporate Announcements', tag: 'Filing' }]
        })
      } catch { return [] as LaneItem[] }
    })(),
  ])
  const policy = [...pib, ...policyNews]
  const category = (title: string) => /budget|capital outlay/i.test(title) ? 'Budget'
    : /indigen|domestic|local manufacturing/i.test(title) ? 'Indigenisation'
      : /FDI|foreign investment|regulation/i.test(title) ? 'FDI/Regulation'
        : /export/i.test(title) ? 'Exports' : 'Procurement'
  return {
    policyItems: dedupeLaneItems(policy).map(item => ({ ...item, tag: category(item.title) })),
    filingItems: dedupeLaneItems([...nseFilings, ...filings]).map(item => ({ ...item, tag: 'Filing' })),
    startupItems: dedupeLaneItems(startup),
  }
}

function dedupeLaneItems(items: LaneItem[]): LaneItem[] {
  const seen = new Set<string>()
  return items.filter(item => {
    const key = item.url.toLowerCase().replace(/[?#].*$/, '')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function sameStartupDeal(candidate: LaneItem, tracked: { title: string; published_date: string; url?: string }[]): boolean {
  const amount = (text: string) => text.match(/(?:₹|\$|€|£|\bINR\b|\bUSD\b)\s?([\d,.]+)\s?(million|mn|m|billion|bn|crore|cr)?/i)?.[0]?.toLowerCase().replace(/\s+/g, '') ?? null
  const company = (text: string) => text.split(/\b(?:raises?|raised|secures?|secured|closes?|closed|funding|series [a-f])\b/i)[0]
    .toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(word => word.length > 3).slice(0, 4)
  const candidateDate = Date.parse(candidate.published_date)
  const candidateAmount = amount(candidate.title)
  const candidateCompany = company(candidate.title)
  return tracked.some(item => {
    if (item.url && item.url === candidate.url) return true
    const date = Date.parse(item.published_date)
    const days = Math.abs(candidateDate - date) / 86_400_000
    const trackedAmount = amount(item.title)
    const trackedCompany = company(item.title)
    const common = candidateCompany.filter(token => trackedCompany.includes(token))
    return days <= 7 && candidateAmount != null && candidateAmount === trackedAmount && common.length > 0
  })
}

// ── Step 4: Maturity-aware consensus score ─────────────────────────────────────

function calculateConsensusScore(
  dealCount90d: number,
  dealCount30d: number,
  mediaCount90d: number,
  maturity: Maturity,
) {
  // Velocity: how fast deals are arriving now vs the prior 60 days
  // > 1 = accelerating, < 1 = decelerating
  const priorRate = Math.max((dealCount90d - dealCount30d) / 60, 0.05)
  const velocityRatio = (dealCount30d / 30) / priorRate
  const accelerating = velocityRatio >= 1.5
  if (maturity === 'MATURE') {
    // For established sectors, the frame is entirely different.
    // Low volume ≠ undiscovered opportunity. It means steady-state or cooling.
    if (dealCount90d >= 5 && mediaCount90d >= dealCount90d * 0.5) {
      return {
        state: 'ACTIVE',
        colour: 'orange',
        explanation: 'Deal flow is running at a healthy pace for a mature sector. Competition for assets is real — pricing reflects that.',
      }
    } else if (dealCount90d >= 2) {
      return {
        state: 'ESTABLISHED',
        colour: 'green',
        explanation: 'A well-established sector with steady deal activity. The market is known and priced — edge comes from execution and relationships, not discovery.',
      }
    } else if (mediaCount90d >= 5) {
      return {
        state: 'NARRATIVE',
        colour: 'red',
        explanation: 'More commentary than transactions right now. The sector is well-understood but deal activity is below the level media interest would suggest.',
      }
    } else {
      return {
        state: 'ESTABLISHED',
        colour: 'grey',
        explanation: 'A mature sector with too little recent deal evidence to call cooling without a documented prior peak.',
      }
    }
  }

  // EMERGING or NASCENT: velocity-weighted signal logic
  if (dealCount90d >= 3 && dealCount90d > mediaCount90d * 1.5) {
    return {
      state: 'EARLY SIGNAL',
      colour: 'green',
      explanation: accelerating
        ? "Deal activity is outpacing media coverage and accelerating — capital is moving faster than the narrative has caught up."
        : "Deal activity in this space is outpacing media coverage — this theme hasn't fully entered the mainstream narrative yet.",
    }
  } else if (dealCount90d >= 3 && mediaCount90d >= dealCount90d * 0.8) {
    return {
      state: 'CONSENSUS',
      colour: 'yellow',
      explanation: accelerating
        ? 'A well-tracked theme that is re-accelerating — deal flow is picking up even as the narrative is already mainstream.'
        : 'This theme has broad market and media attention — the narrative is well-formed and most participants are already aware.',
    }
  } else if (dealCount90d < 3 && mediaCount90d >= 5) {
    return {
      state: 'HYPE',
      colour: 'red',
      explanation: 'Media coverage is running well ahead of actual deal activity — interest is outpacing real capital deployment.',
    }
  } else if (accelerating && dealCount90d >= 1) {
    return {
      state: 'EARLY SIGNAL',
      colour: 'green',
      explanation: 'Deal count is low in absolute terms but the recent rate is accelerating sharply — worth watching for confirmation.',
    }
  } else {
    return {
      state: 'QUIET',
      colour: 'grey',
      explanation: 'Limited deal activity and media coverage — either very early stage or not yet an active theme.',
    }
  }
}

// ── Step 4b: Thematic stage ────────────────────────────────────────────────────

type ThematicStage = 'Directional' | 'Exploratory' | 'Emerging' | 'Consensus' | 'Crowded' | 'Exhausted' | 'Insufficient data'

function calculateThematicStage(
  consensusState: string,
  count90d: number,
  mediaCount90d: number,
  hasPriorPeak: boolean,
): { stage: ThematicStage; meaning: string } {
  if (count90d < SIGNAL_THRESHOLDS.MIN_DEALS_FOR_DIRECTIONAL) {
    return { stage: 'Insufficient data', meaning: 'Not enough tracked data to place this thesis.' }
  }
  if (count90d < SIGNAL_THRESHOLDS.MIN_DEALS_FOR_STAGE) {
    return { stage: 'Directional', meaning: 'More than one tracked deal points to an early direction, but the sample is too small to call a market-wide trend.' }
  }
  if ((consensusState === 'COOLING' || consensusState === 'NARRATIVE') && hasPriorPeak) {
    return { stage: 'Exhausted', meaning: 'Narrative is detaching from capital — the theme has peaked and is repricing.' }
  }
  if (consensusState === 'HYPE' || (mediaCount90d > count90d * 2.5 && count90d > 2)) {
    return { stage: 'Crowded', meaning: 'Media saturation is outrunning transaction evidence — narrative has gotten ahead of reality.' }
  }
  if (consensusState === 'CONSENSUS' || consensusState === 'ACTIVE' || consensusState === 'ESTABLISHED') {
    return { stage: 'Consensus', meaning: 'Theme is widely recognised. Most active participants already see it.' }
  }
  if (consensusState === 'EARLY SIGNAL') {
    return { stage: 'Emerging', meaning: 'Capital is moving before consensus has formed — consistent with early institutional positioning.' }
  }
  return { stage: 'Emerging', meaning: 'Early-stage activity with limited confirmation.' }
}

// ── Step 4c: Narrative velocity ────────────────────────────────────────────────

type NarrativeVelocityLabel = 'Accelerating' | 'Steady' | 'Slowing' | 'Peaked' | 'Absent'

function calculateNarrativeVelocity(media30d: number, media90d: number): {
  ratio: number
  label: NarrativeVelocityLabel
  description: string
} {
  if (media90d < 3) {
    return { ratio: 0, label: 'Absent', description: 'No narrative visible yet — either pre-coverage or not a named theme.' }
  }
  const prior60dRate = Math.max((media90d - media30d) / 60, 0.1)
  const recent30dRate = media30d / 30
  const ratio = recent30dRate / prior60dRate

  if (ratio >= 1.8) return { ratio, label: 'Accelerating', description: 'Coverage rate in the last 30 days is significantly above the prior 60-day pace — consensus is forming fast.' }
  if (ratio >= 0.7) return { ratio, label: 'Steady', description: 'Narrative forming at a consistent rate — no sharp acceleration or deceleration visible.' }
  if (ratio >= 0.3) return { ratio, label: 'Slowing', description: 'Coverage growth is tapering from a higher base — narrative formation is decelerating.' }
  return { ratio, label: 'Peaked', description: 'Coverage rate has dropped sharply — the narrative may have already peaked ahead of capital deployment.' }
}

// ── Step 5: Gemini thesis ──────────────────────────────────────────────────────

type SignalAssessment = {
  verdict: string
  badge: string
  confidence: number
  displayNote: string | null
  showRawVerdict: boolean
}

function calculateSignalAssessment(params: {
  rawVerdict: string
  sourceCount: number
  dataVolume: number
  signalClarityScore: number
}): SignalAssessment {
  const signalClarity = Math.max(0, Math.min(1, params.signalClarityScore / 100))
  const confidence = Math.round((
    (params.sourceCount >= 5 ? 1 : params.sourceCount / 5) * 0.4 +
    (params.dataVolume >= 20 ? 1 : params.dataVolume / 20) * 0.3 +
    signalClarity * 0.3
  ) * 100) / 100

  // Confidence is now purely a graded label on top of the real read — it
  // never replaces or hides the verdict. A thin sample means "treat this
  // directionally," not "we have nothing to tell you." The thesis writer
  // is told to write honestly around thin data,
  // so the gate's only job here is to set expectations, not suppress output.
  if (confidence < 0.2) {
    return {
      verdict: params.rawVerdict,
      badge: 'EARLY READ',
      confidence,
      displayNote: `Based on ${params.sourceCount} source(s) and ${params.dataVolume} tracked item(s) — thin enough that this is a directional lead, not a settled call. Read the analysis below for the structural reasoning behind it.`,
      showRawVerdict: true,
    }
  }

  if (confidence < 0.6) {
    return {
      verdict: params.rawVerdict,
      badge: 'DIRECTIONAL',
      confidence,
      displayNote: `Based on ${params.sourceCount} sources and ${params.dataVolume} tracked items. Directionally useful, not yet statistically robust.`,
      showRawVerdict: true,
    }
  }

  return {
    verdict: params.rawVerdict,
    badge: confidence > 0.8 ? 'HIGH CONFIDENCE' : 'MODERATE CONFIDENCE',
    confidence,
    displayNote: null,
    showRawVerdict: true,
  }
}

// ── Step 5b: Premia Read ───────────────────────────────────────────────────────

async function generatePremiaRead(params: {
  userInput: string
  sector: string
  geography: string
  consensusState: string
  signalAssessment: SignalAssessment
  thematicStage: ThematicStage
  narrativeVelocityLabel: NarrativeVelocityLabel
  count90d: number
  mediaCount90d: number
  sourceCount: number
  dataVolume: number
  signalClarityScore: number
  velocityRatio: number
  maturity: Maturity
  signalTier: string
  confidencePercent: number
  headlines?: string[]
  count365d?: number
}): Promise<string> {
  const prompt = `Write a concise Premia Read for a sector analysis page.

Use exactly three sentences and no more than 70 words: (1) state the observed deal finding first, naming a tracked deal where available; (2) state what the evidence cannot establish; (3) state what evidence or change in the next 90-day window would change the call. No opener or filler.

Rules:
- Use only supplied tracked facts and headlines; do not add generic sector context or invent deal details.
- With fewer than two tracked deals in the last 90 days, describe only observed items and do not infer a trend or assign a stage. Avoid "emerging theme", "early capital positioning", "durable", "institutional-led growth", and "suggests momentum".
- Never conflict with the supplied classification or confuse product customers with M&A acquirers/investors.
- Limited coverage means the sample may be incomplete, not that market activity is absent.
- Do not say deal flow leads media when mentions exceed deals, or that media leads deal flow when deals exceed mentions.
- No recommendations, unsupported risks, or generic sector context. Banned filler: "it is worth noting", "robust", "landscape", "ecosystem", "transformative", "stakeholders", "well-positioned", "this underscores", "this highlights".

Data:
- Thesis: ${params.userInput}
- Sector: ${params.sector}
- Geography: ${params.geography}
- Signal: ${params.consensusState}
- Confidence badge: ${params.signalAssessment.badge}
- Composite confidence: ${params.signalAssessment.confidence}
- Thematic stage: ${params.thematicStage}
- Narrative velocity: ${params.narrativeVelocityLabel}
- Deals (90d): ${params.count90d} · Media mentions (90d): ${params.mediaCount90d}
- Signal gap direction: ${gapDirectionLabel({ deals: params.count90d, media: params.mediaCount90d })}. Your view must agree with this direction: never say capital is moving ahead of the narrative when media mentions exceed deals, and never say narrative is outpacing capital when deals exceed media mentions.
- Signal tier (controls how strong a claim may be): ${params.signalTier}. Tier wording to use: "${tierWording(params.signalTier)}". For a limited tier, give a cautious directional read tied to the observed deal/media counts; do not claim a confirmed market-wide trend, consensus, consolidation, or strong momentum. Never describe limited activity as sufficient or strong, and do not close with a generic risk such as "macroeconomic shocks"; name a specific risk drawn from the data above.
- Independent sources tracked: ${params.sourceCount}
- Tracked items: ${params.dataVolume}
- Signal clarity: ${params.signalClarityScore}/100
- Capital-to-narrative ratio: ${params.velocityRatio.toFixed(2)}x
- Sector maturity: ${params.maturity}
- Signal tier: ${params.signalTier}
- Confidence percent: ${params.confidencePercent}%
- Deal names/headlines (90 days first, then 12 months): ${(params.headlines ?? []).slice(0, 6).join(' | ') || 'No named tracked deals'}
- Tracked deal count in 12 months: ${params.count365d ?? params.count90d}

Return only one paragraph. No headers, no labels, no preamble.`

  let validationFailure = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const retryInstruction = attempt ? `\nCONSISTENCY CHECK FAILURE: ${validationFailure}. Regenerate once, correcting this issue exactly.` : ''
      const text = (await timed('premia_read', () => generateContent(`${prompt}${retryInstruction}`, MODELS.premiaRead, 'premia_read'))).trim()
      const contradiction = premiaReadGapContradiction(text, { deals: params.count90d, media: params.mediaCount90d })
      const tone = premiaReadToneViolation(text, {
        tier: params.signalTier,
        headlines: params.headlines ?? [],
        consensusState: params.consensusState,
        count90d: params.count90d,
      })
      const structure = premiaReadStructureViolation(text, { count90d: params.count90d })
      validationFailure = contradiction ? `contradicts the deal/media counts (${contradiction})`
        : tone ? `overstates or conflicts with thin evidence (${tone})`
          : structure ?? (text.length <= 60 ? 'the read is too short' : '')
      if (!validationFailure) return text
      console.warn('[premia_read] consistency check failed:', validationFailure)
    } catch (error) {
      validationFailure = error instanceof Error ? error.message : 'generation failed'
      console.warn('[premia_read] generation attempt failed:', validationFailure)
      if (attempt === 1) break
    }
  }
  {
    const dealCount = pluralize(params.count90d, 'tracked deal')
    const dealVerb = params.count90d === 1 ? 'was' : 'were'
    const mediaCount = pluralize(params.mediaCount90d, 'media mention')
    const fallbacks: Record<ThematicStage, string> = {
      'Directional': `${dealCount} ${dealVerb} reported in ${params.geography} ${params.sector} in the last 90 days. This small set cannot establish a market-wide direction. More independently sourced deals in the next 90-day window would strengthen or change this read.`,
      'Exploratory': `The tracked record includes ${dealCount} and ${mediaCount} in ${params.geography} ${params.sector} in the last 90 days. This sample cannot establish a market-wide pattern. More independently sourced deals and coverage would change the call.`,
      'Emerging': `Tracked activity in ${params.geography} ${params.sector} is classified as ${params.thematicStage} on the last 90 days. This classification reflects the tracked evidence and does not establish a broader market trend. A sustained change in deal count or source coverage would change the call.`,
      'Consensus': `Tracked activity in ${params.geography} ${params.sector} is classified as ${params.thematicStage} on the last 90 days. This read describes the tracked signals and may not represent the full market. A material change in deal or media activity would change the classification.`,
      'Crowded': `Tracked activity in ${params.geography} ${params.sector} is classified as ${params.thematicStage} on the last 90 days. The classification reflects observed deal and media counts, not every market participant. A sustained shift in either signal would change the call.`,
      'Exhausted': `Tracked activity in ${params.geography} ${params.sector} is classified as ${params.thematicStage} on the last 90 days. This describes the observed signals and is not a forecast. Renewed deal activity or a change in media coverage would change the call.`,
      'Insufficient data': `${dealCount} ${dealVerb} reported in ${params.geography} ${params.sector} in the last 90 days. This sample is too small to establish a market direction or stage. More independently sourced deals in the next 90-day window would allow a stronger call.`,
    }
    return fallbacks[params.thematicStage]
  }
}

// ── Handler ────────────────────────────────────────────────────────────────────

// Resolves to undefined after ms, and never rejects, so a slow or failed side task cannot fail the analysis.
async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let t: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p.catch(() => undefined), new Promise<undefined>(resolve => { t = setTimeout(() => resolve(undefined), ms) })])
  } finally {
    if (t) clearTimeout(t)
  }
}

function filterMarketContextByScope(market: Awaited<ReturnType<typeof getMarketContext>>, sector: string, geography: string) {
  if (!market) return null
  const relevantSources = (market.research_sources ?? []).filter(source => relevanceScore(source.title, source.content, sector, geography).accepted)
  const sourceUrls = new Set(relevantSources.map(source => source.url))
  const scopedField = <T extends { source_url: string | null }>(field: T) => field.source_url && sourceUrls.has(field.source_url)
    ? field
    : { ...field, value: null, source_name: null, source_url: null }
  const keyInsightIsRelevant = Boolean(market.key_insight && relevanceScore(market.key_insight, '', sector, geography).accepted)
  return {
    ...market,
    market_size: scopedField(market.market_size),
    cagr: scopedField(market.cagr),
    ev_revenue: scopedField(market.ev_revenue),
    ev_ebitda: scopedField(market.ev_ebitda),
    key_insight: keyInsightIsRelevant ? market.key_insight : null,
    research_sources: relevantSources,
  }
}

export async function POST(req: NextRequest) {
  const timer = new StageTimer()
  try {
    return await runWithTimer(timer, () => handleAnalyse(req))
  } finally {
    console.log('[analyse-timing]', JSON.stringify(timer.summary()))
  }
}

async function handleAnalyse(req: NextRequest) {
  try {
    const { thesis, skipThesis } = await req.json()
    if (!thesis?.trim()) {
      return NextResponse.json({ error: 'thesis is required' }, { status: 400 })
    }

    // Step 1: parse thesis
    let sector = 'Other', geography = 'Other', raw_query = thesis
    let parsedQuery = parseAnalysisQuery(thesis)
    try {
      const parsed = await parseThesis(thesis)
      parsedQuery = parsed
      sector = parsed.sector
      geography = parsed.geography
      raw_query = parsed.raw_query
    } catch {
      // A provider failure must not erase terms already resolved by the local parser.
      sector = parsedQuery.sector
      geography = parsedQuery.geography
      raw_query = parsedQuery.raw_query || thesis.slice(0, 60)
    }
    if (sector === 'Other' && /\b(defen[cs]e|aerospace)\b/i.test(thesis)) {
      sector = 'Defence & Aerospace'
    } else if (sector === 'Other' && /\b(financial services|banking|wealth management|payments|asset management|insurance)\b/i.test(thesis)) {
      sector = 'Financial Services'
    }
    if (geography === 'Other' && /\b(dubai|uae|abu dhabi|gcc)\b/i.test(thesis)) {
      geography = 'Middle East'
    }
    const explicitUaeCity = /\bdubai\b/i.test(thesis)
      ? 'Dubai, UAE'
      : /\babu dhabi\b/i.test(thesis) ? 'Abu Dhabi, UAE' : null
    const reportGeography = explicitUaeCity ?? (geography === 'Other' ? 'Global (no geography specified)' : geography)
    parsedQuery = { ...parsedQuery, sector, geography, scope: sector !== 'Other' && geography !== 'Other' ? 'sector-geography' : sector !== 'Other' ? 'sector-only' : geography !== 'Other' ? 'geography-only' : 'unresolved' }
    const benchmarkGeography = explicitUaeCity
      ? 'UAE'
      : /\b(?:uae|united arab emirates)\b/i.test(thesis) ? 'United Arab Emirates'
        : geography === 'Other' ? 'Global' : geography

    // Steps 1b + role-separated stored signal data + market context in parallel
    // The research prefetch is awaited (own 15 s cap, errors swallowed) so its cache write finishes before the response ends.
    const [maturityResult, storedSignalData, fallbackDealData, fallbackMediaData, marketContext, publicLanes] = await Promise.all([
      timed('maturity_total', async () => await withTimeout(classifyMaturity(thesis, sector, geography), 8_000) ?? { maturity: 'NASCENT' as Maturity, reason: 'Maturity context timed out; classification uses tracked evidence.' }),
      timed('stored_data', () => withTimeout(getStoredSignalData(sector, geography, raw_query), 14_000)),
      timed('deal_fetch', async () => await withTimeout(getDealData(geography, raw_query, undefined, thesis), 18_000) ?? emptyDealData()),
      timed('media_count', async () => await withTimeout(getMediaMentionCount(raw_query, geography, sector, thesis), 14_000) ?? { score: 0, score30d: 0, uniqueSources: 0, sourceNames: [], headlines: [] }),
      timed('market_context', () => withTimeout(getMarketContext(sector, benchmarkGeography, raw_query), 14_000)),
      timed('public_lanes', async () => await withTimeout(getPublicResearchLanes(raw_query, geography), 14_000) ?? { policyItems: [], filingItems: [], startupItems: [] }),
      skipThesis === true ? timed('research_prefetch', () => withTimeout(prefetchSectorResearch(sector, reportGeography), 15_000)) : Promise.resolve(undefined),
    ]).then(r => r.slice(0, 6) as [Awaited<ReturnType<typeof classifyMaturity>>, Awaited<ReturnType<typeof getStoredSignalData>>, Awaited<ReturnType<typeof getDealData>>, Awaited<ReturnType<typeof getMediaMentionCount>>, Awaited<ReturnType<typeof getMarketContext>>, Awaited<ReturnType<typeof getPublicResearchLanes>>])
    const scopedMarketContext = filterMarketContextByScope(marketContext, sector, geography)
    // Prefer the richer of the stored and live query-specific deal sets. A
    // stored media match must not mask deals found by the live search.
    const dealData = storedSignalData?.dealData && storedSignalData.dealData.count90d >= fallbackDealData.count90d
      ? storedSignalData.dealData
      : fallbackDealData
    let widenedDealData: Awaited<ReturnType<typeof getDealData>> | null = null
    let regionalDealData: Awaited<ReturnType<typeof getDealData>> | null = null
    let expansionDescription: string | null = null
    const initialSourceNames = [
      ...(dealData.dealTapeItems as { source?: string }[]).flatMap(item => (item.source ?? '').split(',').map(source => source.trim()).filter(Boolean)),
      ...(storedSignalData?.mediaData.sourceNames ?? []),
      ...fallbackMediaData.sourceNames,
    ]
    const initialSourceCount = new Set(initialSourceNames).size
    let expansionTimedOut = false
    if (dealData.count90d < SIGNAL_THRESHOLDS.MIN_DEALS_FOR_STAGE || initialSourceCount < SIGNAL_THRESHOLDS.MIN_SOURCES_FOR_STAGE) {
      // Capped at 8 s: on timeout the first fetch's data is used unchanged.
      const expandedDealData = await timed('expansion_rerun', () => withTimeout(getDealData(geography, raw_query, { sector }, thesis), 6_000))
      if (!expandedDealData) {
        expansionTimedOut = true
        const t = currentTimer()
        if (t) t.flags.expansion_timed_out = true
      } else {
        expansionDescription = geography === 'Middle East'
          ? `Expanded sector terms and geography from ${geography} to Dubai, UAE and GCC; checked a 12-month window.`
          : geography === 'Other'
            ? 'Expanded sector terms and ran multiple global-query variants; checked a 12-month window.'
            : `Expanded sector terms for ${geography}; checked a 12-month window.`
        // Preserve the exact-scope set for stats and classification. The
        // expanded set is context evidence and is surfaced with its own tier.
        widenedDealData = expandedDealData
        expansionDescription = `Widened sector search; ${expandedDealData.count365d} additional-scope deal candidates checked over 12 months. Exact-scope counts remain unchanged.`
      }
    }
    if (dealData.count90d < SIGNAL_THRESHOLDS.MIN_DEALS_FOR_DIRECTIONAL) {
      const parentRegion = parentGeography(geography)
      if (parentRegion) {
        regionalDealData = await timed('regional_deal_widening', () => withTimeout(getDealData(parentRegion, raw_query, { sector }, thesis), 6_000)) ?? null
      }
    }
    const trackedBeforeStartup = dealData.dealTapeItems.map(item => ({ title: item.title, published_date: item.published_date, url: item.url }))
    const dealLaneCandidates = [
      ...publicLanes.startupItems.map(item => ({ ...item, tag: 'Startup tracker' })),
      ...publicLanes.filingItems.map(item => ({ ...item, tag: 'Filing' })),
    ].filter(item => hasDealTransactionPhrase(item.title) && !dealExclusionReason(item.title, item.source, item.source))
    const laneRelevance = await withTimeout(assessRelevanceInChunks(dealLaneCandidates.map(item => ({ title: item.title, url: item.url })), thesis, sector, geography, raw_query), 6_000) ?? new Map<string, ItemRelevanceResult>()
    const additions = dealLaneCandidates.filter(item => {
      const match = laneRelevance.get(item.url) ?? laneRelevance.get(item.title)
      if (!match) return false
      const tags = tagDealScope({ sector, geography, targetSector: match.target_sector, targetGeography: match.target_geography, sectorMatchHint: match.is_sector_match })
      return Boolean(match.is_sector_match && match.is_geography_match && match.confidence >= 0.68 && tags.is_core) &&
        !sameStartupDeal(item, [...trackedBeforeStartup, ...dealLaneCandidates.slice(0, dealLaneCandidates.indexOf(item))])
    })
      .map(item => ({ ...item, source: item.source || 'Public source lane' }))
    if (additions.length) {
      const addedDates = additions.map(item => new Date(item.published_date))
      const add30 = addedDates.filter(date => date >= nDaysAgo(30)).length
      Object.assign(dealData, {
        dealTapeItems: [...dealData.dealTapeItems, ...additions].sort((a, b) => b.published_date.localeCompare(a.published_date)),
        count30d: dealData.count30d + add30,
        count90d: dealData.count90d + additions.length,
        count365d: dealData.count365d + additions.length,
        chartData: dealData.chartData.map(point => {
          const month = new Date(`${point.month} 1`)
          const added = addedDates.filter(date => date.getFullYear() === month.getFullYear() && date.getMonth() === month.getMonth()).length
          return { ...point, deal_count: point.deal_count + added }
        }),
        evidenceItems: [...additions.map(item => ({ ...item, isTranslated: false })), ...dealData.evidenceItems].slice(0, 5),
        synthesisItems: [...additions, ...dealData.synthesisItems].slice(0, 15),
        buyerItems: [...dealData.buyerItems, ...additions.map(item => ({ title: item.title }))],
      })
    }
    const startupItemsDeduped = publicLanes.startupItems.filter(item => !sameStartupDeal(item, [...trackedBeforeStartup, ...additions]))
    const { chartData, dealTapeItems, evidenceItems, synthesisItems, count30d, count90d, countPrior90d, count365d } = dealData
    const storedParties = new Map((storedSignalData?.dealData.dealTapeItems ?? []).map(item => [item.url, item]))
    const enrichedDealTapeItems = dealTapeItems.map(item => {
      const party = storedParties.get(item.url) as { buyer_name?: string | null; target_name?: string | null } | undefined
      return { ...item, buyer_name: party?.buyer_name ?? null, target_name: party?.target_name ?? null }
    })
    // Merge stored feed coverage with the live RSS query. Empty cached data
    // must not mask fresh mentions, and overlapping publishers count once.
    const storedMedia = storedSignalData?.mediaData
    const mediaSourceNames = Array.from(new Set([...(storedMedia?.sourceNames ?? []), ...fallbackMediaData.sourceNames]))
    const mediaCount90d = Math.max(storedMedia?.score ?? 0, fallbackMediaData.score)
    const mediaCount30d = Math.max(storedMedia?.score30d ?? 0, fallbackMediaData.score30d)
    const mediaUniqueSources = mediaSourceNames.length
    const dealSourceNames = new Set(
      (dealTapeItems as { source?: string }[]).flatMap(item => (item.source ?? '').split(',').map(source => source.trim()).filter(Boolean))
    )
    const confidenceMetadata = {
      distinct_deal_source_count: dealSourceNames.size,
      distinct_narrative_source_count: mediaUniqueSources,
      source_names: Array.from(new Set(Array.from(dealSourceNames).concat(mediaSourceNames))),
      feed_health_summary: storedSignalData?.confidenceMetadata.feed_health_summary ?? [],
    }


    // Step 4
    let consensus = calculateConsensusScore(count90d, count30d, mediaCount90d, maturityResult.maturity)
    const priorRate = Math.max((count90d - count30d) / 60, 0.05)
    const velocityRatio = (count30d / 30) / priorRate
    let thematicStage = calculateThematicStage(consensus.state, count90d, mediaCount90d, false)
    const narrativeVelocity = calculateNarrativeVelocity(mediaCount30d, mediaCount90d)

    // Additional signal metrics and lightweight buyer composition heuristics.
    // Keep the buyer panel aligned to a consistent 90-day signal window and never
    // imply a buyer type when the transaction record is silent.
    const classifyBuyerFromTitle = (title: string, buyerName?: string | null) => {
      const t = title.toLowerCase()
      if (/sovereign wealth|sovereign fund|swf|state owned|government-backed|state-backed/.test(t)) return 'SWF'
      if (/private equity|pe firm|buyout|buyout firm|buyout fund|leveraged buyout|lbo|take private|buyout sponsor/.test(t)) return 'Private Equity'
      if (/series [abcedf]|seed round|venture capital|vc firm|angel investor|venture-backed|raised|growth equity|series\s+[a-z]+/.test(t)) return 'VC'
      if (/acquir|acquired by|acquires|acquisition|merger|takeover|strategic acquisition|strategic buyer|signed acquisition|purchase of/.test(t)) return 'Strategic'
      return buyerName?.trim() ? 'Named buyer' : 'Undisclosed / unclassified'
    }

    const buyerCounts: Record<string, number> = {
      Strategic: 0,
      'Private Equity': 0,
      VC: 0,
      SWF: 0,
      'Named buyer': 0,
      'Undisclosed / unclassified': 0,
    }
    const currentBuyerItems = enrichedDealTapeItems.filter(item => new Date(item.published_date) >= nDaysAgo(90))
    for (const item of currentBuyerItems) {
      const cls = classifyBuyerFromTitle(item.title, item.buyer_name)
      buyerCounts[cls] = (buyerCounts[cls] ?? 0) + 1
    }
    const totalBuyerSignals = Object.values(buyerCounts).reduce((s, v) => s + v, 0)
    const buyerPercentages = toPercentages(Object.values(buyerCounts))
    const buyerComposition = Object.fromEntries(
      Object.keys(buyerCounts).map((key, i) => [key, buyerPercentages[i]])
    )

    // Premia score: weighted combination of normalized volume, recency, source breadth, and clarity
    const norm = (v: number, max = 50) => Math.min(100, Math.round((v / max) * 100))
    const dataVolumeScore = norm(count90d, 30)
    const recencyScore = norm(count30d, 12)
    const sourceBreadthScore = Math.min(100, Math.round((mediaUniqueSources / 20) * 100))
    const signalClarityScore = Math.max(10, Math.min(95, 80 - Math.abs((count90d - mediaCount90d)) * 4))
    const premiaScore = Math.round((dataVolumeScore * 0.3) + (recencyScore * 0.25) + (sourceBreadthScore * 0.2) + (signalClarityScore * 0.25))
    const sourceNames = new Set((confidenceMetadata.source_names ?? []).map(source => source.trim()).filter(Boolean))
    const sourceCount = sourceNames.size
    const dataVolume = count90d + mediaCount90d
    const baseSignalAssessment = calculateSignalAssessment({
      rawVerdict: consensus.state,
      sourceCount,
      dataVolume,
      signalClarityScore,
    })
    const activeMonths = activeMonthsInWindow(chartData, 3)
    const baseConfidencePercent = Math.round(baseSignalAssessment.confidence * 100)
    const signalTier = getSignalTier({ deals90d: count90d, sourceCount, activeMonths, confidence: baseConfidencePercent })
    const signalAssessment: SignalAssessment = signalTier === 'insufficient'
      ? {
          verdict: 'INSUFFICIENT DATA',
          badge: 'Low (coverage-limited)',
          confidence: Math.min(baseSignalAssessment.confidence, 0.29),
          displayNote: 'Tracked deal coverage is below the minimum for a stage call; sector context remains available.',
          showRawVerdict: false,
        }
      : signalTier === 'limited'
        ? {
            verdict: 'DIRECTIONAL READ',
            badge: 'Directional · thin sample',
            confidence: Math.min(baseSignalAssessment.confidence, 0.49),
            displayNote: `A small sample of ${count90d} tracked deals points to an early direction. Treat it as a clue, not a market-wide pattern.`,
            showRawVerdict: true,
          }
        : baseSignalAssessment
    const confidencePercent = Math.round(signalAssessment.confidence * 100)
    const lowDataMode = signalTier === 'insufficient'
    if (lowDataMode) {
      consensus = {
        state: 'INSUFFICIENT DATA',
        colour: 'grey',
        explanation: 'The tracked set is below the configured minimum for a market-stage call.',
      }
    }
    const momentum = calculateMomentum(count90d, countPrior90d ?? 0)
    const dealMomentumPct = momentum == null ? null : Math.round(momentum * 100)
    const priorPeak = hasDocumentedPriorPeak(chartData, count90d, SIGNAL_THRESHOLDS.MIN_DEALS_FOR_STAGE)
    const showSignalGap = !lowDataMode && shouldShowSignalGap(mediaCount90d, count90d)
    const showDealTrend = signalTier === 'sufficient' && shouldShowDealTrend(chartData)
    thematicStage = signalTier === 'insufficient'
      ? { stage: 'Insufficient data', meaning: 'Fewer than two tracked deals were found, so the evidence cannot support a directional read.' }
      : signalTier === 'limited'
        ? { stage: 'Directional', meaning: 'More than one tracked deal points to an early direction, but the sample is too small to call a market-wide trend.' }
        : calculateThematicStage(consensus.state, count90d, mediaCount90d, priorPeak)

    // Narrative velocity numeric (0-100) from ratio (map 0..3+ to 0..100)
    const nvRatio = narrativeVelocity.ratio || 0
    const narrativeVelocityScore = Math.max(0, Math.min(100, Math.round((Math.min(nvRatio, 3) / 3) * 100)))

    // Confidence band derived from data volume (used for signal strength)
    const confidence: 'high' | 'medium' | 'low' =
      count90d >= 20 ? 'high' : count90d >= 7 ? 'medium' : 'low'
    const count12m = count365d
    let quietRun = 0
    let longestQuietGapMonths = 0
    for (const item of chartData) {
      quietRun = Number(item.deal_count ?? 0) === 0 ? quietRun + 1 : 0
      longestQuietGapMonths = Math.max(longestQuietGapMonths, quietRun)
    }
    const windowDisagreement = count90d === 0 && count12m > 0
      ? `No tracked deals in the last 90 days, while ${count12m} tracked deal${count12m === 1 ? '' : 's'} appear in 12 months.`
      : count90d > 0 && count12m > count90d * 2
        ? `${count90d} deals were tracked in the last 90 days, compared with ${count12m} in 12 months.`
        : null

    // Signal strength label derived from confidence + clarity
    const signalStrength = ((): 'Weak' | 'Moderate' | 'Dense' => {
      if (signalTier !== 'sufficient') return 'Weak'
      const clarity = signalClarityScore
      if (confidence === 'high' || (clarity >= 65 && premiaScore >= 60)) return 'Dense'
      if (clarity >= 40 || premiaScore >= 45) return 'Moderate'
      return 'Weak'
    })()

    // Why bullets: 3–5 short, data-derived lines
    const whyBullets: string[] = []
    whyBullets.push(`${pluralize(count90d, 'transaction')} in last 90 days`)
    if (showSignalGap && count90d > mediaCount90d) whyBullets.push('Deal activity exceeds media activity')
    else if (showSignalGap && mediaCount90d > count90d) whyBullets.push('Media attention exceeds confirmed transactions')
    if (count30d > 0 && signalTier === 'sufficient') {
      whyBullets.push(count90d < 10
        ? `Recent activity: ${count30d} of ${count90d} tracked item(s) occurred in the last 30 days`
        : dealMomentumPct == null
          ? 'Deal momentum needs a prior period'
          : `Deal momentum: ${dealMomentumPct >= 0 ? `+${dealMomentumPct}%` : `${dealMomentumPct}%`} vs prior`
      )
    }
    // dominant buyer type
    const dominantBuyer = Object.entries(buyerComposition).sort((a, b) => Number(b[1]) - Number(a[1]))[0]
    if (dominantBuyer && Number(dominantBuyer[1]) > 40) {
      const dominantBuyerCount = buyerCounts[dominantBuyer[0]] ?? 0
      whyBullets.push(totalBuyerSignals < 10
        ? `${dominantBuyer[0]} buyers appear in ${dominantBuyerCount} of ${totalBuyerSignals} observed signal(s)`
        : `${dominantBuyer[0]} buyers dominate recent activity (${dominantBuyer[1]}%)`
      )
    }
    // trim to 3-5
    while (whyBullets.length > 5) whyBullets.pop()

    // Key insights: three short bullets (max 15 words)
    const standout: string[] = []
    // Unusual: high deal/media gap
    if (signalTier === 'sufficient' && Math.abs(count90d - mediaCount90d) >= Math.max(3, Math.round(0.4 * Math.max(count90d, mediaCount90d)))) {
      standout.push(count90d > mediaCount90d ? `${count90d} deals vs ${mediaCount90d} mentions` : `${mediaCount90d} mentions vs ${count90d} deals`)
    }
    // concentration in last 30 days
    if (signalTier === 'sufficient' && count30d >= Math.max(2, Math.round(0.4 * count90d))) standout.push(`${count30d} deals in last 30 days`)
    // buyer dominance
    if (dominantBuyer && Number(dominantBuyer[1]) >= 50) {
      const dominantBuyerCount = buyerCounts[dominantBuyer[0]] ?? 0
      standout.push(totalBuyerSignals < 10
        ? `${dominantBuyer[0]} appears in ${dominantBuyerCount} of ${totalBuyerSignals} observed signal(s)`
        : `${dominantBuyer[0]} account for ${dominantBuyer[1]}% of signals`
      )
    }
    const threeThings = signalTier === 'sufficient' ? standout.slice(0, 3) : []

    // Scenario triggers (simple rules)
    const scenarioTriggers = signalTier === 'sufficient' ? [
      { event: 'Media coverage triples', likelyImpact: 'Moves toward crowded' },
      { event: 'Deal volume declines sharply', likelyImpact: 'Weakens conviction' },
      { event: 'PE activity accelerates', likelyImpact: 'Changes market structure' },
      { event: 'Venture funding surges', likelyImpact: 'Increases narrative velocity' },
    ] : []


    // Steps 5 + premia read in parallel
    const thesisParams = {
      userInput: thesis,
      sector,
      geography: reportGeography,
      consensusState: consensus.state,
      count30d,
      count90d,
      count365d,
      mediaCount90d,
      synthesisItems,
      marketContext: scopedMarketContext,
      signalTier,
      confidencePercent,
      sourceCount,
      activeMonths,
      expansionDescription,
    }
    // Without skipThesis the route returns a cheap facts-only read; the written thesis comes from /api/thesis.
    const factsOnly = skipThesis === true ? null : buildFactsOnly({
      count30d,
      count90d,
      count365d,
      mediaCount90d,
      sourceCount,
      items: synthesisItems as { title?: string; url?: string; published_date?: string; source?: string }[],
      benchmarks: scopedMarketContext,
    })
    const [thesisText, premiaRead] = await Promise.all([
      Promise.resolve(factsOnly?.text ?? ''),
      timed('premia_read_total', async () => await withTimeout(generatePremiaRead({
        userInput: thesis,
        sector,
        geography: reportGeography,
        consensusState: consensus.state,
        signalAssessment,
        thematicStage: thematicStage.stage,
        narrativeVelocityLabel: narrativeVelocity.label,
        count90d,
        count365d,
        mediaCount90d,
        sourceCount,
        dataVolume,
        signalClarityScore,
        velocityRatio,
        maturity: maturityResult.maturity,
        signalTier,
        confidencePercent,
        headlines: (synthesisItems as { title?: string }[]).map(i => i.title ?? '').filter((t): t is string => Boolean(t)),
      }), 9_000) ?? (count90d === 0
        ? `No tracked deals were captured for ${sector} in ${reportGeography} in the last 90 days. This reflects the tracked source set and cannot establish sector-wide activity or direction. Two qualifying deals in 90 days would support a directional call.`
        : `${pluralize(count90d, 'tracked deal')} ${count90d === 1 ? 'was' : 'were'} captured for ${sector} in ${reportGeography} in the last 90 days. This small tracked sample cannot establish sector-wide direction. Additional independently sourced deals in the next 90 days would change the call.`)),
      // Resolve and extract the top deals now so the thesis step finds them in the deal-facts cache.
      skipThesis === true
        ? timed('deal_facts_prefetch', () => withTimeout(
            prefetchDealFacts((synthesisItems as { title?: string; url?: string; published_date?: string; source?: string }[]).filter((i): i is { title: string; url: string; published_date?: string; source?: string } => Boolean(i.title && i.url)), { limit: 6, budgetMs: 8_000 }),
            8_500,
          ))
        : Promise.resolve(undefined),
    ]).then(r => [r[0], r[1]] as [string, string])

    // Thin pages need useful, explicitly non-deal context. Search is free RSS
    // plus existing public research; failure is isolated from deal classification.
    const sectorContextResult = await withTimeout(getSectorContext({
      sector,
      geography: reportGeography,
      query: `${thesis} ${raw_query}`,
      market: scopedMarketContext,
      trackedDeals: enrichedDealTapeItems.map(item => ({ title: item.title, url: item.url, published_date: item.published_date, source: item.source })),
      regionalDeals: (regionalDealData?.dealTapeItems ?? []).filter(item => !enrichedDealTapeItems.some(core => core.url === item.url)).map(item => ({ title: item.title, url: item.url, published_date: item.published_date, source: item.source })),
      policyItems: publicLanes.policyItems,
      filingItems: publicLanes.filingItems,
      startupItems: startupItemsDeduped,
    }), 12_000)
    const sectorContext = sectorContextResult ?? fallbackSectorContext({
      sector,
      geography: reportGeography,
      market: scopedMarketContext,
      trackedDeals: enrichedDealTapeItems.map(item => ({ title: item.title, url: item.url, published_date: item.published_date, source: item.source })),
    })
    const regionalTimelineCount = sectorContext?.timeline.filter(item => item.tier === 'Regional context').length ?? 0
    const regionalDealCount = sectorContext?.timeline.filter(item => item.tier === 'Regional context' && item.tag === 'Regional deal').length ?? 0
    const regionalContextCount = Math.max(0, regionalTimelineCount - regionalDealCount)
    const adjacentTimelineCount = sectorContext?.timeline.filter(item => item.tier === 'Adjacent context').length ?? 0
    const cutoff12mMs = nDaysAgo(365).getTime()
    const cutoff180Ms = nDaysAgo(180).getTime()
    const core180Count = enrichedDealTapeItems.filter(item => {
      const date = new Date(item.published_date).getTime()
      return Number.isFinite(date) && date >= cutoff180Ms
    }).length
    const core12mCount = enrichedDealTapeItems.filter(item => {
      const date = new Date(item.published_date).getTime()
      return Number.isFinite(date) && date >= cutoff12mMs
    }).length
    const widenedSectorItems = (widenedDealData?.dealTapeItems ?? []).filter(item => !enrichedDealTapeItems.some(core => core.url === item.url))
    const evidence = {
      core90d: count90d,
      core180d: core180Count,
      core12m: core12mCount,
      widenedSector12m: widenedSectorItems.length,
      regionalDeals12m: regionalDealCount,
      regional12m: regionalContextCount,
      adjacent12m: adjacentTimelineCount,
      corePrior90d: countPrior90d ?? 0,
      coreSources: dealSourceNames.size,
    }
    const classification = classifyAnalysis(evidence)
    const scopeLabel = `${pluralize(count90d, 'core deal')} in ${geography} over 90 days; ${pluralize(core12mCount, 'core deal')} over 12 months; ${pluralize(widenedSectorItems.length, 'widened-sector item')}; ${pluralize(regionalDealCount, 'regional deal')}; ${pluralize(regionalContextCount, 'regional context item')}; ${pluralize(adjacentTimelineCount, 'adjacent item')}`
    const itemsPassingRelevance = new Set([
      ...dealTapeItems,
      ...(sectorContext?.timeline ?? []),
      ...(sectorContext?.sources ?? []),
      ...(scopedMarketContext?.research_sources ?? []),
    ].map(item => item.url).filter((url): url is string => Boolean(url))).size
    const analysis = {
      query: { ...parsedQuery, original: thesis },
      evidence: { ...evidence, itemsPassingRelevance },
      counts: { core90d: count90d, core180d: core180Count, core12m: core12mCount, widenedSector12m: widenedSectorItems.length, regionalDeals12m: regionalDealCount, regional12m: regionalContextCount, adjacent12m: adjacentTimelineCount, dealSources: dealSourceNames.size, mediaItems90d: mediaCount90d },
      classification: { ...classification, scopeLabel },
      rules: ANALYSIS_RULES,
      context: { ...(sectorContext ?? {}), items: sectorContext?.timeline ?? [], sources: sectorContext?.sources ?? [], primer: sectorContext?.primer ?? [] },
    }
    const analysisValidation = validateAnalysis(analysis)
    if (!analysisValidation.valid) console.error('[analysis-validator] failed; using factual read:', analysisValidation.failures)
    const policyTags = new Set(['Procurement', 'Indigenisation', 'Budget', 'FDI/Regulation', 'Exports', 'Official source'])
    const policySourceNames = new Set([
      ...publicLanes.policyItems.map(item => item.source),
      ...(sectorContext?.timeline ?? []).filter(item => item.tier === 'Regional context' && item.tag && policyTags.has(item.tag)).map(item => item.source),
    ].filter(Boolean))
    const benchmarkParts = [
      scopedMarketContext?.market_size.value != null
        ? `reported market size of $${scopedMarketContext.market_size.value.toFixed(1)}bn (${scopedMarketContext.market_size.geography_scope ?? reportGeography}, ${scopedMarketContext.market_size.year ?? 'year not stated'})`
        : null,
      scopedMarketContext?.cagr.value != null
        ? `${scopedMarketContext.cagr.value.toFixed(1)}% reported CAGR (${scopedMarketContext.cagr.geography_scope ?? reportGeography}, ${scopedMarketContext.cagr.period ?? 'period not stated'})`
        : null,
    ].filter((part): part is string => Boolean(part))
    const benchmarkCitationIds = [
      sectorContext?.sources.find(source => source.title === 'Market size benchmark')?.id,
      sectorContext?.sources.find(source => source.title === 'CAGR benchmark')?.id,
    ].filter((id): id is number => Number.isInteger(id))
    const primerClaim = sectorContext?.primer.find(section => ['size_and_growth', 'structure', 'what_it_is'].includes(section.key))?.claims[0]
    const citedPrimerClaim = primerClaim
      ? `${primerClaim.text.replace(/[.!?]+$/, '')}${primerClaim.sourceIds.map(id => ` [${id}]`).join('')}`
      : benchmarkParts.length ? `${sector} in ${reportGeography} has ${benchmarkParts.join(' and ')}${benchmarkCitationIds.map(id => ` [${id}]`).join('')}` : `The available background sources describe ${sector} in ${reportGeography}`
    const thinDataRead = lowDataMode
      ? `${citedPrimerClaim}. The exact-scope record contains ${pluralize(count90d, 'tracked deal')} in 90 days and ${pluralize(core12mCount, 'tracked deal')} in 12 months. Wider searches found ${pluralize(widenedSectorItems.length, 'sector-adjacent deal candidate')}, ${pluralize(regionalDealCount, 'regional deal')}, ${pluralize(regionalContextCount, 'relevant regional context item')}, and ${pluralize(adjacentTimelineCount, 'relevant adjacent-context item')} in the last 24 months. Wider items describe context, not a core deal trend; ${SIGNAL_THRESHOLDS.MIN_DEALS_FOR_DIRECTIONAL} core tracked deals in 90 days meet the existing directional threshold.`
      : premiaRead
    const safeThinRead = `${sector} in ${geography}: ${benchmarkParts.join('; ') || 'no sourced sector benchmark passed relevance checks'}. The exact-scope record contains ${pluralize(count90d, 'tracked deal')} in 90 days and ${pluralize(core12mCount, 'tracked deal')} in 12 months. Widened evidence includes ${pluralize(widenedSectorItems.length, 'sector-adjacent candidate')} and ${pluralize(regionalTimelineCount + adjacentTimelineCount, 'relevant context item')}. The sample does not establish a market-wide trend; ${SIGNAL_THRESHOLDS.MIN_DEALS_FOR_DIRECTIONAL} core tracked deals in 90 days meet the directional threshold.`
    const finalPremiaRead = lowDataMode ? (analysisValidation.valid ? thinDataRead : safeThinRead) : premiaRead
    const finalSignalAssessment = lowDataMode && classification.direction === 'Early signal (limited data)'
      ? { ...signalAssessment, verdict: 'EARLY SIGNAL (LIMITED DATA)', displayNote: `Evidence is limited and comes from ${analysis.classification.scopeLabel}. Wider evidence does not change the 90-day tracked-deal stage threshold.`, showRawVerdict: false }
      : signalAssessment

    Object.assign(analysis, {
      note: getAIStatusNote(),
      classification: {
        ...analysis.classification,
        tier: signalTier,
        lowDataMode,
        consensus,
        assessment: finalSignalAssessment,
        thematicStage,
      },
      thresholds: SIGNAL_THRESHOLDS,
      counts: {
        ...analysis.counts,
        core30d: count30d,
        corePrior90d: countPrior90d ?? 0,
        core12mChart: count12m,
        activeMonths,
        mediaItems30d: mediaCount30d,
        sourceCount,
        mediaSources: mediaUniqueSources,
        totalItemsTracked: dataVolume,
      },
      coverage: {
        sourceNames: Array.from(sourceNames),
        dealSourceNames: Array.from(dealSourceNames),
        mediaSourceNames,
        dealPublisherCount: confidenceMetadata.distinct_deal_source_count,
        mediaPublisherCount: confidenceMetadata.distinct_narrative_source_count,
        feedHealth: confidenceMetadata.feed_health_summary,
        lanes: {
          deals: dealSourceNames.size,
          media: mediaUniqueSources,
          filings: new Set(publicLanes.filingItems.map(item => item.source)).size,
          policy: policySourceNames.size,
          startupTrackers: new Set(startupItemsDeduped.map(item => item.source)).size,
        },
      },
      metrics: {
        averageMonthly12m: Math.round((count12m / 12) * 10) / 10,
        longestQuietGapMonths,
        windowDisagreement,
        analysisAsOf: new Date().toISOString(),
        expansionDescription,
        expansionTimedOut,
        velocityRatio: Math.round(velocityRatio * 100) / 100,
        signalGap: showSignalGap ? count90d - mediaCount90d : null,
        showSignalGap,
        showDealTrend,
        evidenceConfidence: confidence,
        signalWindowLabel: '90-day signal window',
        contextWindowLabel: '12-month context window',
        narrativeVelocity,
        premiaScore: signalTier === 'sufficient' ? premiaScore : confidencePercent,
        dealMomentum: dealMomentumPct,
        narrativeVelocityScore,
        signalStrength,
      },
      deals: { chart: chartData, tape: enrichedDealTapeItems, policy: publicLanes.policyItems, filings: publicLanes.filingItems, startupTrackers: startupItemsDeduped },
      market: scopedMarketContext,
      sources: { evidence: evidenceItems },
      narrative: {
        premiaRead: finalPremiaRead,
        fullAnalysis: thesisText,
        fullAnalysisSources: factsOnly?.sources ?? [],
        fullAnalysisInputs: skipThesis === true ? thesisParams : undefined,
        why: whyBullets,
        threeThings,
        scenarioTriggers,
      },
      parties: {
        buyerComposition: totalBuyerSignals > 0 ? buyerComposition : undefined,
        buyerCounts,
        buyerSampleCount: totalBuyerSignals,
        buyerNames: Array.from(new Set(currentBuyerItems.map(item => item.buyer_name?.trim()).filter((name): name is string => Boolean(name)))),
      },
    })
    return NextResponse.json({ analysis })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    console.error('Analyse error:', message)
    return NextResponse.json({ error: 'Analysis failed', detail: message }, { status: 500 })
  }
}
