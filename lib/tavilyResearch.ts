import { tavily } from '@tavily/core'

// ── Types ──────────────────────────────────────────────────────────────────────

export type SourcedMetric<T> = T & {
  source_title: string
  source_name: string
  source_url: string
  source_date: string | null
  segment_scope: string
  scope_match: 'exact' | 'narrower' | 'unverified'
}

export type CAGREstimate = SourcedMetric<{
  value: number
  period: string | null
  geography_scope: string
}>

export type MarketSizeEstimate = SourcedMetric<{
  value_usd_bn: number
  year: number | null
  geography_scope: string
}>

export type ValuationMetric = {
  value: number | null
  source_title: string | null
  source_name: string | null
  source_url: string | null
  geography_scope: string | null
  source_date: string | null
  segment_scope: string | null
  scope_match: 'exact' | 'narrower' | 'unverified' | null
}

export type ValuationContext = {
  ev_revenue: ValuationMetric
  ev_ebitda: ValuationMetric
}

export type MarketCharacteristics = {
  competition_density: 'high' | 'medium' | 'low' | null
  capital_inflow_trend: 'increasing' | 'stable' | 'decreasing' | null
  media_heat: 'high' | 'medium' | 'low' | null
}

export type MarketResearch = {
  market_overview: {
    sector: string
    geography: string
  }
  growth_signals: {
    cagr_estimates: CAGREstimate[]
    market_size_estimates: MarketSizeEstimate[]
  }
  valuation_context: ValuationContext
  market_characteristics: MarketCharacteristics
  key_insights: string[]
  raw_snippets: string[]
  research_sources: { title: string; url: string; source: string; date: string | null; content: string }[]
}

// ── Domain blocklist — common SEO content farm patterns ───────────────────────

const BLOCKED_DOMAINS = new Set([
  'scribd.com', 'slideshare.net', 'coursehero.com', 'studocu.com', 'park.edu',
  'prnewswire.com', 'businesswire.com', 'globenewswire.com',
  'einpresswire.com', 'accesswire.com', 'openpr.com',
  'markets.businessinsider.com', 'finance.yahoo.com',
  'digitaljournal.com', 'whatech.com', 'custommarketinsights.com',
  'marketresearchfuture.com', 'cognitivemarketresearch.com',
  'dataintelo.com', 'factmr.com', 'futuremarketinsights.com',
])

function domainOf(url: string): string {
  try { return new URL(url).hostname.replace('www.', '') } catch { return '' }
}

// Teaching pages (.edu) and raw cloud-storage hosts are low quality, unless the page is a PDF report from a named publisher.
export function isSpammy(url: string): boolean {
  const domain = domainOf(url)
  if (BLOCKED_DOMAINS.has(domain) || Array.from(BLOCKED_DOMAINS).some(b => domain.endsWith(`.${b}`))) return true
  const lowQualityHost = /\.edu$/.test(domain) || /(^|\.)amazonaws\.com$/.test(domain) || /(^|\.)storage\.googleapis\.com$/.test(domain) || /\.blob\.core\.windows\.net$/.test(domain)
  if (!lowQualityHost) return false
  let path = ''
  try { path = new URL(url).pathname } catch { /* ignore */ }
  const namedPublisherReport = /\.pdf$/i.test(path) && /(report|outlook|survey|review|index)/i.test(path) && !/amazonaws\.com$|storage\.googleapis\.com$|blob\.core\.windows\.net$/.test(domain)
  return !namedPublisherReport
}

// ── Extraction helpers ─────────────────────────────────────────────────────────

function extractCAGR(text: string): { value: number; period: string | null } | null {
  const patterns = [
    /CAGR\s+(?:of\s+)?(\d+\.?\d*)\s*%/i,
    /(\d+\.?\d*)\s*%\s+CAGR/i,
    /CAGR[:\s]+(\d+\.?\d*)\s*%/i,
    /grow(?:ing|s|th)?\s+at\s+(?:a\s+)?(\d+\.?\d*)\s*%/i,
    /compound(?:ed|ing)?\s+annual.*?(\d+\.?\d*)\s*%/i,
  ]
  for (const re of patterns) {
    const m = text.match(re)
    if (m) {
      const value = parseFloat(m[1])
      if (value > 0.5 && value < 60) {
        const period = text.match(/20\d\d\s*[-–—]\s*20\d\d/)?.[0]?.replace(/\s/g, '') ?? null
        return { value, period }
      }
    }
  }
  return null
}

function extractMarketSize(text: string): { value_usd_bn: number; year: number | null } | null {
  // Match patterns like "$76.2 billion", "USD 76.2 bn", "76.2 billion USD"
  const patterns = [
    /(?:USD|US\$|\$)\s*(\d[\d,]*\.?\d*)\s*(billion|bn)\b/i,
    /(\d[\d,]*\.?\d*)\s*(billion|bn)\s+(?:USD|US\$|\$)/i,
    /(?:market|size|valued?)\s+(?:at\s+)?(?:USD|US\$|\$)\s*(\d[\d,]*\.?\d*)\s*(billion|bn)/i,
    /(\d[\d,]*\.?\d*)\s*(billion|bn)\s+(?:market|industry)/i,
    // Trillion → convert
    /(?:USD|US\$|\$)\s*(\d[\d,]*\.?\d*)\s*(trillion)\b/i,
  ]
  for (const re of patterns) {
    const m = re.exec(text)
    if (m) {
      const raw = parseFloat(m[1].replace(/,/g, ''))
      if (!isFinite(raw) || raw <= 0) continue
      const unit = m[2]?.toLowerCase()
      const value_usd_bn = unit === 'trillion' ? raw * 1000 : raw
      if (value_usd_bn > 0.01 && value_usd_bn < 100_000) {
        const sentenceStart = Math.max(text.lastIndexOf('.', m.index), text.lastIndexOf('!', m.index), text.lastIndexOf('?', m.index)) + 1
        const sentenceEndCandidates = ['.', '!', '?'].map(mark => text.indexOf(mark, m.index + m[0].length)).filter(index => index >= 0)
        const sentenceEnd = sentenceEndCandidates.length ? Math.min(...sentenceEndCandidates) : text.length
        const metricSentence = text.slice(sentenceStart, sentenceEnd)
        const yearMatch = metricSentence.match(/\b(20\d\d)\b/)
        const year = yearMatch ? parseInt(yearMatch[1]) : null
        return { value_usd_bn, year }
      }
    }
  }
  return null
}

function extractEVMultiple(text: string, type: 'revenue' | 'ebitda'): number | null {
  const label = type === 'revenue' ? '(?:revenue|sales)' : '(?:EBITDA|ebitda)'
  const patterns = [
    new RegExp(`EV\\s*\\/\\s*${label}[^\\d]{0,20}(\\d+\\.?\\d*)\\s*x`, 'i'),
    new RegExp(`(\\d+\\.?\\d*)\\s*x\\s+EV\\s*\\/\\s*${label}`, 'i'),
    new RegExp(`${label}\\s+multiple[^\\d]{0,20}(\\d+\\.?\\d*)\\s*x`, 'i'),
    new RegExp(`valuation\\s+multiple[^\\d]{0,20}(\\d+\\.?\\d*)\\s*x`, 'i'),
  ]
  for (const re of patterns) {
    const m = text.match(re)
    if (m) {
      const v = parseFloat(m[1])
      if (v > 0.5 && v < 200) return v
    }
  }
  return null
}

export function metricSegmentScope(text: string, subject: string): { segment_scope: string; scope_match: 'exact' | 'narrower' | 'unverified' } {
  const normalizedSubject = subject.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const source = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  if (/\bvertical\s+(?:b2b\s+)?saas\b/.test(source) || /\bvertical\s+b2b\b/.test(source)) {
    const segment_scope = /\bvertical\s+(?:b2b\s+)?saas\b/.test(source) ? 'Vertical B2B SaaS' : 'Vertical B2B'
    return { segment_scope, scope_match: normalizedSubject.includes('vertical') && normalizedSubject.includes(segment_scope.toLowerCase()) ? 'exact' : 'narrower' }
  }
  if (/\bb2b\s+saas\b/.test(source) || /\bbusiness to business\s+saas\b/.test(source)) {
    return { segment_scope: 'B2B SaaS', scope_match: normalizedSubject.includes('b2b saas') ? 'exact' : 'narrower' }
  }
  if (/\bsaas\b/.test(source)) {
    return { segment_scope: 'SaaS (B2B/B2C scope not stated)', scope_match: normalizedSubject.includes('saas') && !normalizedSubject.includes('b2b') ? 'exact' : 'unverified' }
  }
  const subjectTerms = normalizedSubject.split(/\s+/).filter(term => term.length > 2)
  if (subjectTerms.length && subjectTerms.every(term => source.includes(term))) return { segment_scope: subject, scope_match: 'exact' }
  return { segment_scope: 'Segment scope not stated by source', scope_match: 'unverified' }
}

function metricExcerpt(text: string, value: number, kind: 'cagr' | 'size' | 'revenue' | 'ebitda'): string {
  const valuePattern = kind === 'cagr' ? new RegExp(`\\b${value}(?:\\.0+)?\\s*%\\s*(?:CAGR|annual growth)?`, 'i')
    : kind === 'size' ? new RegExp(`(?:USD|US\\$|\\$)?\\s*${value}(?:\\.0+)?\\s*(?:bn|billion|trillion)`, 'i')
      : new RegExp(`(?:EV\\s*\\/\\s*(?:revenue|sales|EBITDA)[^\\n]{0,30}|${value}(?:\\.0+)?\\s*x[^\\n]{0,25})`, 'i')
  const match = valuePattern.exec(text)
  if (match) return text.slice(Math.max(0, match.index - 90), Math.min(text.length, match.index + match[0].length + 90))
  return text.slice(0, 180)
}

function sourceName(url: string, title: string): string {
  const domain = domainOf(url)
  // Known quality sources get their brand name
  const KNOWN: Record<string, string> = {
    'mordorintelligence.com': 'Mordor Intelligence',
    'marketsandmarkets.com': 'MarketsandMarkets',
    'grandviewresearch.com': 'Grand View Research',
    'statista.com': 'Statista',
    'imarc.com': 'IMARC',
    'alliedmarketresearch.com': 'Allied Market Research',
    'fortunebusinessinsights.com': 'Fortune Business Insights',
    'ft.com': 'Financial Times',
    'reuters.com': 'Reuters',
    'bloomberg.com': 'Bloomberg',
    'wsj.com': 'Wall Street Journal',
    'economictimes.indiatimes.com': 'Economic Times',
    'livemint.com': 'Mint',
    'techcrunch.com': 'TechCrunch',
    'business-standard.com': 'Business Standard',
    'inc42.com': 'Inc42',
    'entrackr.com': 'Entrackr',
    'crunchbase.com': 'Crunchbase',
    'pitchbook.com': 'PitchBook',
  }
  return KNOWN[domain] ?? title ?? domain
}

function extractCompetitionDensity(snippets: string[]): 'high' | 'medium' | 'low' | null {
  const text = snippets.join(' ').toLowerCase()
  const high = ['highly competitive', 'intensely competitive', 'crowded market', 'saturated', 'hundreds of startups', 'fierce competition', 'fragmented with many']
  const low  = ['nascent market', 'early stage', 'few players', 'limited competition', 'underpenetrated', 'greenfield']
  if (high.some(s => text.includes(s))) return 'high'
  if (low.some(s => text.includes(s))) return 'low'
  // Presence of named competitors suggests at least medium density
  if (text.match(/competitors?\s+include|key players?\s+include|major players/i)) return 'medium'
  return null
}

function extractCapitalInflowTrend(snippets: string[]): 'increasing' | 'stable' | 'decreasing' | null {
  const text = snippets.join(' ').toLowerCase()
  const up   = ['investment surge', 'record funding', 'increasing investment', 'growing investment', 'strong inflows', 'vc funding rose', 'funding increased']
  const down = ['funding declined', 'investment slowdown', 'funding winter', 'pullback', 'reduced investment', 'vc funding fell']
  if (up.some(s => text.includes(s))) return 'increasing'
  if (down.some(s => text.includes(s))) return 'decreasing'
  return 'stable'
}

function extractMediaHeat(snippets: string[]): 'high' | 'medium' | 'low' | null {
  const text = snippets.join(' ').toLowerCase()
  const high = ['booming', 'explosive growth', 'rapidly expanding', 'hot sector', 'high interest', 'significant attention']
  const low  = ['niche market', 'limited coverage', 'underreported', 'quiet sector']
  if (high.some(s => text.includes(s))) return 'high'
  if (low.some(s => text.includes(s))) return 'low'
  return 'medium'
}

function extractKeyInsights(snippets: string[], maxInsights = 3): string[] {
  const insights: string[] = []
  for (const snippet of snippets) {
    // Pull sentences that contain signal words
    const sentences = snippet
      .split(/(?<=[.!?])\s+/)
      .filter(s => s.length > 40 && s.length < 220)
      .filter(s => /(?:key|driver|trend|growth|challenge|opportunity|significant|notable|dominant|leading|major)/i.test(s))
    for (const s of sentences) {
      if (insights.length >= maxInsights) break
      const clean = s.trim().replace(/\s+/g, ' ')
      if (!insights.some(i => i.slice(0, 30) === clean.slice(0, 30))) {
        insights.push(clean)
      }
    }
    if (insights.length >= maxInsights) break
  }
  return insights
}

// ── Tavily search layer ────────────────────────────────────────────────────────

export type TavilyResult = {
  title: string
  url: string
  content: string
  score: number
  publishedDate?: string
}

export async function runSearch(client: ReturnType<typeof tavily>, query: string): Promise<TavilyResult[]> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const res = await Promise.race([
        client.search(query, { maxResults: 3, searchDepth: 'advanced', includeAnswer: false }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Tavily timeout')), 9000) }),
      ])
      return (res.results ?? []).filter(r => !isSpammy(r.url))
    } catch { if (attempt === 1) return [] }
    finally { if (timer) clearTimeout(timer) }
  }
  return []
}

// ── Public API ─────────────────────────────────────────────────────────────────

export async function getMarketResearch(
  sector: string,
  geography: string,
  searchQuery?: string
): Promise<MarketResearch> {
  const client = tavily({ apiKey: process.env.TAVILY_API_KEY! })
  const geo = geography
  // Use caller-supplied search query (e.g. "protein India") when available —
  // it's more specific than the broad sector label (e.g. "Agriculture Tech")
  const sec = searchQuery ?? sector

  // Run all searches in parallel
  const [cagrBatches, sizeBatches, valuationBatches, fundingResults, competitiveResults, trendsResults] =
    await Promise.all([
      Promise.all([runSearch(client, `${sec} market CAGR forecast ${geo}`)]),
      Promise.all([runSearch(client, `${sec} market size ${geo}`), runSearch(client, `${sec} industry revenue ${geo} ${new Date().getFullYear()}`), runSearch(client, `${sec} market report ${geo}`)]),
      Promise.all([runSearch(client, `${sec} EV/revenue multiple`), runSearch(client, `${sec} valuation multiples EV/EBITDA`), runSearch(client, `Damodaran ${sec} US industry EV/Sales EV/EBITDA industry data`)]),
      runSearch(client, `${geo} ${sec} startup funding investment venture capital 2024`),
      runSearch(client, `${geo} ${sec} competitive landscape key players market`),
      runSearch(client, `${geo} ${sec} market trends emerging opportunities 2024`),
    ])
  const cagrResults = cagrBatches.flat()
  const sizeResults = sizeBatches.flat()
  const valuationResults = valuationBatches.flat()

  // Deduplicate across all results by URL
  const seenUrls = new Set<string>()
  const allResults: TavilyResult[] = []
  for (const batch of [cagrResults, sizeResults, valuationResults, fundingResults, competitiveResults, trendsResults]) {
    for (const r of batch) {
      if (!seenUrls.has(r.url)) {
        seenUrls.add(r.url)
        allResults.push(r)
      }
    }
  }

  const geoLower = geo.toLowerCase()

  // Common alternate forms for geographies — Tavily results rarely use the full name
  const GEO_ALIASES: Record<string, string[]> = {
    'united states': ['united states', ' us ', 'u.s.', 'usa', 'american'],
    'united kingdom': ['united kingdom', ' uk ', 'u.k.', 'british', 'england'],
    'india': ['india', 'indian'],
    'uae': ['uae', 'united arab emirates', 'emirati'],
    'germany': ['germany', 'german'],
    'france': ['france', 'french'],
    'southeast asia': ['southeast asia', 'sea region', 'asean'],
    'middle east': ['middle east', 'mena', 'gcc', 'gulf', 'uae', 'dubai', 'abu dhabi', 'emirates', 'saudi', 'qatar', 'kuwait', 'bahrain', 'oman'],
    'latin america': ['latin america', 'latam'],
    'south africa': ['south africa', 'southern africa'],
    'eastern europe': ['eastern europe', 'cee'],
  }
  const geoAliases = GEO_ALIASES[geoLower] ?? [geoLower]
  const matchesGeo = (text: string) => {
    const t = text.toLowerCase()
    return geoAliases.some(alias => t.includes(alias))
  }
  const explicitGlobalScope = (text: string) => /\b(global|worldwide|world market)\b/i.test(text)

  // Extract CAGR estimates — require geography term in the snippet to avoid
  // picking up global market figures that mention the geography incidentally
  const cagrEstimates: CAGREstimate[] = []
  for (const r of [...cagrResults, ...sizeResults]) {
    const text = r.content + ' ' + r.title
    if (!matchesGeo(text) || explicitGlobalScope(text)) continue
    const extracted = extractCAGR(text)
    if (extracted) {
      const excerpt = metricExcerpt(text, extracted.value, 'cagr')
      const scope = metricSegmentScope(excerpt, sec)
      const geographyVerified = matchesGeo(excerpt)
      cagrEstimates.push({
        ...extracted,
        geography_scope: geographyVerified ? geography : 'Geography scope not stated',
        source_title: r.title,
        source_name: sourceName(r.url, r.title),
        source_url: r.url,
        source_date: r.publishedDate ?? null,
        ...scope,
        scope_match: geographyVerified ? scope.scope_match : 'unverified',
      })
    }
  }

  // Extract market size estimates — same geo-relevance guard
  const sizeEstimates: MarketSizeEstimate[] = []
  for (const r of [...sizeResults, ...cagrResults]) {
    const text = r.content + ' ' + r.title
    if (!matchesGeo(text) || explicitGlobalScope(text)) continue
    const extracted = extractMarketSize(text)
    if (extracted) {
      const excerpt = metricExcerpt(text, extracted.value_usd_bn, 'size')
      const scope = metricSegmentScope(excerpt, sec)
      const geographyVerified = matchesGeo(excerpt)
      sizeEstimates.push({
        ...extracted,
        geography_scope: geographyVerified ? geography : 'Geography scope not stated',
        source_title: r.title,
        source_name: sourceName(r.url, r.title),
        source_url: r.url,
        source_date: r.publishedDate ?? null,
        ...scope,
        scope_match: geographyVerified ? scope.scope_match : 'unverified',
      })
    }
  }

  // Extract valuation multiples
  const ev_revenue: ValuationMetric = { value: null, source_title: null, source_name: null, source_url: null, geography_scope: null, source_date: null, segment_scope: null, scope_match: null }
  const ev_ebitda: ValuationMetric = { ...ev_revenue }
  const setMetric = (metric: ValuationMetric, value: number, r: TavilyResult, excerpt: string) => {
    const geographyVerified = matchesGeo(excerpt)
    const segment = metricSegmentScope(excerpt, sec)
    metric.value = value
    metric.source_title = r.title
    metric.source_name = sourceName(r.url, r.title)
    metric.source_url = r.url
    metric.source_date = r.publishedDate ?? null
    metric.geography_scope = geographyVerified ? geography : 'Geography scope not stated'
    metric.segment_scope = segment.segment_scope
    metric.scope_match = geographyVerified ? segment.scope_match : 'unverified'
  }

  for (const r of valuationResults) {
    const text = r.content + ' ' + r.title
    if (!matchesGeo(text) || explicitGlobalScope(text)) continue
    const revenue = extractEVMultiple(text, 'revenue')
    const ebitda = extractEVMultiple(text, 'ebitda')
    if (ev_revenue.value == null && revenue != null) setMetric(ev_revenue, revenue, r, metricExcerpt(text, revenue, 'revenue'))
    if (ev_ebitda.value == null && ebitda != null) setMetric(ev_ebitda, ebitda, r, metricExcerpt(text, ebitda, 'ebitda'))
  }
  let valuationScope: string | null = (ev_revenue.value != null || ev_ebitda.value != null) ? geography : null

  const globalResults: TavilyResult[] = []
  if (!cagrEstimates.length || !sizeEstimates.length || valuationScope == null) {
    const [globalGrowth, globalValuation] = await Promise.all([
      !cagrEstimates.length || !sizeEstimates.length
        ? runSearch(client, `global ${sec} market size CAGR worldwide`)
        : Promise.resolve([]),
      valuationScope == null
        ? runSearch(client, `global ${sec} EV revenue multiple EV EBITDA valuation`)
        : Promise.resolve([]),
    ])
    globalResults.push(...globalGrowth, ...globalValuation)
    for (const r of globalGrowth) {
      const text = `${r.content} ${r.title}`
      if (!explicitGlobalScope(text)) continue
      const cagr = extractCAGR(text)
      if (cagr && !cagrEstimates.length) {
        const scope = metricSegmentScope(metricExcerpt(text, cagr.value, 'cagr'), sec)
        cagrEstimates.push({
          ...cagr,
          geography_scope: 'Global',
          source_title: r.title,
          source_name: sourceName(r.url, r.title),
          source_url: r.url,
          source_date: r.publishedDate ?? null,
          ...scope,
        })
      }
      const size = extractMarketSize(text)
      if (size && !sizeEstimates.length) {
        const scope = metricSegmentScope(metricExcerpt(text, size.value_usd_bn, 'size'), sec)
        sizeEstimates.push({
          ...size,
          geography_scope: 'Global',
          source_title: r.title,
          source_name: sourceName(r.url, r.title),
          source_url: r.url,
          source_date: r.publishedDate ?? null,
          ...scope,
        })
      }
    }
    for (const r of globalValuation) {
      const text = `${r.content} ${r.title}`
      if (!explicitGlobalScope(text)) continue
      const revenue = extractEVMultiple(text, 'revenue')
      const ebitda = extractEVMultiple(text, 'ebitda')
      if (ev_revenue.value == null && revenue != null) setMetric(ev_revenue, revenue, r, metricExcerpt(text, revenue, 'revenue'))
      if (ev_ebitda.value == null && ebitda != null) setMetric(ev_ebitda, ebitda, r, metricExcerpt(text, ebitda, 'ebitda'))
      if ((revenue != null || ebitda != null) && valuationScope == null) valuationScope = 'Global'
      if (valuationScope === 'Global') {
        if (revenue != null) {
          ev_revenue.geography_scope = 'Global'
          ev_revenue.scope_match = metricSegmentScope(metricExcerpt(text, revenue, 'revenue'), sec).scope_match
        }
        if (ebitda != null) {
          ev_ebitda.geography_scope = 'Global'
          ev_ebitda.scope_match = metricSegmentScope(metricExcerpt(text, ebitda, 'ebitda'), sec).scope_match
        }
      }
    }
  }

  // Extract market characteristics from competitive + funding + trends snippets
  const characteristicSnippets = [
    ...competitiveResults.map(r => r.content),
    ...fundingResults.map(r => r.content),
    ...trendsResults.map(r => r.content),
  ]

  // Extract key insights from all results, weighted toward research & news
  const insightSnippets = [...allResults, ...globalResults]
    .sort((a, b) => b.score - a.score)
    .map(r => r.content)

  return {
    market_overview: { sector: sec, geography: geo },

    growth_signals: {
      cagr_estimates:        cagrEstimates,
      market_size_estimates: sizeEstimates,
    },

    valuation_context: { ev_revenue, ev_ebitda },

    market_characteristics: {
      competition_density:  extractCompetitionDensity(characteristicSnippets),
      capital_inflow_trend: extractCapitalInflowTrend([...fundingResults.map(r => r.content)]),
      media_heat:           extractMediaHeat(insightSnippets),
    },

    key_insights: extractKeyInsights(insightSnippets),

    // Top results for Gemini synthesis — scored, deduplicated, with URLs for attribution
    raw_snippets: [...allResults, ...globalResults]
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map(r => `SOURCE: ${sourceName(r.url, r.title)}\nURL: ${r.url}\n${r.content.slice(0, 350)}`),
    research_sources: [...allResults, ...globalResults]
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map(r => ({ title: r.title, url: r.url, source: sourceName(r.url, r.title), date: r.publishedDate ?? null, content: r.content.slice(0, 700) })),
  }
}
