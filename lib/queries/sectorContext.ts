import { createHash } from 'node:crypto'
import type { MarketContextResult } from './marketContext'
import { relevanceScore } from '../analysis/core'
import { callAnalysisModel, MODELS } from '../thesis/config'

export type ContextSource = { id?: number; title: string; url: string; source: string; date: string; content?: string }
type IdentifiedContextSource = Omit<ContextSource, 'id'> & { id: number }
export type PrimerClaim = { text: string; sourceIds: number[] }
export type PrimerSection = { key: string; title: string; claims: PrimerClaim[] }
export type ContextTimelineItem = ContextSource & { tier: 'Tracked deal' | 'Regional context' | 'Adjacent context'; tag?: string }
type ContextPolicyItem = { title: string; url: string; published_date: string; source: string; tag?: string }
type ContextLaneItem = ContextPolicyItem
export type SectorContext = {
  primer: PrimerSection[]
  sources: IdentifiedContextSource[]
  timeline: ContextTimelineItem[]
  searchSummary: string
  searchedSteps: string[]
  indicators: { label: string; value: string; year: string; geography: string; source: string; url: string }[]
}

const SB_URL = process.env.SUPABASE_URL
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const CACHE_MAX_AGE = 24 * 60 * 60 * 1000
const REQUEST_TIMEOUT = 1100

const COUNTRY_MENTIONS: [RegExp, string][] = [
  [/\b(?:uae|united arab emirates|dubai|abu dhabi)\b/i, 'United Arab Emirates'],
  [/\b(?:india|indian)\b/i, 'India'], [/\b(?:singapore|singaporean)\b/i, 'Singapore'],
  [/\b(?:indonesia|indonesian)\b/i, 'Indonesia'], [/\b(?:vietnam|vietnamese)\b/i, 'Vietnam'],
  [/\b(?:thailand|thai)\b/i, 'Thailand'], [/\b(?:malaysia|malaysian)\b/i, 'Malaysia'],
  [/\b(?:philippines|filipino)\b/i, 'Philippines'], [/\b(?:united states|usa|american)\b/i, 'United States'],
  [/\b(?:united kingdom|britain|british)\b/i, 'United Kingdom'], [/\b(?:australia|australian)\b/i, 'Australia'],
  [/\b(?:canada|canadian)\b/i, 'Canada'], [/\b(?:germany|german)\b/i, 'Germany'],
  [/\b(?:france|french)\b/i, 'France'], [/\b(?:japan|japanese)\b/i, 'Japan'],
  [/\b(?:saudi arabia|saudi)\b/i, 'Saudi Arabia'], [/\b(?:qatar|qatari)\b/i, 'Qatar'],
  [/\b(?:bahrain|bahraini)\b/i, 'Bahrain'], [/\b(?:oman|omani)\b/i, 'Oman'],
  [/\b(?:kuwait|kuwaiti)\b/i, 'Kuwait'], [/\b(?:south korea|korean)\b/i, 'South Korea'],
]

function researchGeography(geography: string, query = '') {
  if (!/^(?:middle east|mena|asia|asia pacific|apac|europe|africa|latin america|global)$/i.test(geography.trim())) return geography
  return COUNTRY_MENTIONS.find(([pattern]) => pattern.test(query))?.[1] ?? geography
}

function decodeXml(value: string) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

function field(xml: string, name: string) {
  const match = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))
  return match ? decodeXml(match[1]).trim() : ''
}

function hostName(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return 'Google News' }
}

async function googleNews(query: string, lang: string, country: string, editions: string) {
  const params = new URLSearchParams({ q: query, hl: lang, gl: country, ceid: editions })
  try {
    const response = await fetch(`https://news.google.com/rss/search?${params}`, {
      headers: { 'User-Agent': 'Premia sector research/1.0' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT),
      next: { revalidate: 86400 },
    })
    if (!response.ok) return []
    const xml = await response.text()
    return Array.from(xml.matchAll(/<item>([\s\S]*?)<\/item>/gi), match => {
      const item = match[1]
      const title = field(item, 'title')
      const url = field(item, 'link')
      const pubDate = field(item, 'pubDate')
      const sourceMatch = item.match(/<source[^>]*>([\s\S]*?)<\/source>/i)
      const published = pubDate ? new Date(pubDate) : null
      const description = field(item, 'description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      return { title, url, source: sourceMatch ? decodeXml(sourceMatch[1]).trim() : hostName(url), date: published && Number.isFinite(published.getTime()) ? published.toISOString().slice(0, 10) : '', content: description }
    }).filter(item => item.title && item.url && item.date)
  } catch { return [] }
}

type FeedNews = Awaited<ReturnType<typeof googleNews>>[number] & { tier?: 'Regional context' | 'Adjacent context'; tag?: string }

const REGIONAL_QUERIES: Record<string, { country: string; lang: string; edition: string; query: string }[]> = {
  'southeast asia': [
    { country: 'SG', lang: 'en-SG', edition: 'SG:en', query: 'logistics freight warehouse port investment' },
    { country: 'ID', lang: 'id-ID', edition: 'ID:id', query: 'logistik pergudangan pelabuhan investasi' },
    { country: 'VN', lang: 'vi-VN', edition: 'VN:vi', query: 'logistics kho vận cảng đầu tư' },
    { country: 'TH', lang: 'th-TH', edition: 'TH:th', query: 'โลจิสติกส์ คลังสินค้า ท่าเรือ ลงทุน' },
    { country: 'MY', lang: 'ms-MY', edition: 'MY:ms', query: 'logistik gudang pelabuhan pelaburan' },
    { country: 'PH', lang: 'en-PH', edition: 'PH:en', query: 'logistics warehouse port investment' },
  ],
  india: [{ country: 'IN', lang: 'hi-IN', edition: 'IN:hi', query: 'रक्षा एयरोस्पेस निवेश अधिग्रहण' }],
  'united arab emirates': [
    { country: 'AE', lang: 'en-AE', edition: 'AE:en', query: 'artificial intelligence AI investment UAE' },
    { country: 'AE', lang: 'ar-AE', edition: 'AE:ar', query: 'الذكاء الاصطناعي استثمار الإمارات' },
  ],
  'middle east': [
    { country: 'AE', lang: 'en-AE', edition: 'AE:en', query: 'AI artificial intelligence UAE investment' },
    { country: 'AE', lang: 'ar-AE', edition: 'AE:ar', query: 'الذكاء الاصطناعي استثمار الإمارات' },
  ],
  'saudi arabia': [{ country: 'SA', lang: 'ar-SA', edition: 'SA:ar', query: 'استثمار الذكاء الاصطناعي السعودية' }],
  qatar: [{ country: 'QA', lang: 'ar-QA', edition: 'QA:ar', query: 'استثمار الذكاء الاصطناعي قطر' }],
  japan: [{ country: 'JP', lang: 'ja-JP', edition: 'JP:ja', query: '人工知能 投資' }],
  germany: [{ country: 'DE', lang: 'de-DE', edition: 'DE:de', query: 'künstliche Intelligenz Investitionen' }],
  france: [{ country: 'FR', lang: 'fr-FR', edition: 'FR:fr', query: 'intelligence artificielle investissement' }],
}

const OFFICIAL_POLICY_DOMAINS: Record<string, string[]> = {
  'southeast asia': ['asean.org', 'gov.sg', 'go.id', 'gov.vn', 'go.th', 'gov.my', 'gov.ph'],
  india: ['pib.gov.in', 'mod.gov.in', 'commerce.gov.in', 'investindia.gov.in'],
  singapore: ['gov.sg'], indonesia: ['go.id'], vietnam: ['gov.vn'], thailand: ['go.th'], malaysia: ['gov.my'], philippines: ['gov.ph'],
  'united states': ['.gov'], 'united kingdom': ['gov.uk'], australia: ['gov.au'], canada: ['canada.ca'], germany: ['bund.de'], france: ['gouv.fr'], japan: ['go.jp'],
  'united arab emirates': ['u.ae', 'ai.gov.ae', 'mof.gov.ae'], 'middle east': ['u.ae', 'ai.gov.ae', 'mof.gov.ae', 'gov.sa', 'gov.qa'],
  'saudi arabia': ['gov.sa'], qatar: ['gov.qa'], bahrain: ['gov.bh'], oman: ['gov.om'], kuwait: ['gov.kw'],
  'south korea': ['go.kr'], brazil: ['gov.br'], mexico: ['gob.mx'],
}

function queryProfile(sector: string, geography: string, query = '') {
  const key = sector.toLowerCase()
  const request = query.toLowerCase()
  const customTopic = request.trim() && request.replace(/[^a-z0-9]+/g, ' ').trim() !== key.replace(/[^a-z0-9]+/g, ' ').trim()
  const isAI = /\b(ai|artificial intelligence)\b/.test(key) || /\b(ai|artificial intelligence)\b/.test(request)
  const synonyms = customTopic ? `${query} ${geography} companies producers brands competition value chain market` : isAI ? `artificial intelligence generative AI machine learning data centres cloud computing ${geography} technology investment` : key.includes('logistic') ? 'supply chain freight forwarding last mile warehousing cold chain 3PL' : key.includes('defen') || key.includes('aerospace') ? 'defence aerospace aircraft military manufacturing' : key.includes('energy') ? 'renewable power electricity energy transition' : `${sector} investment companies market`
  const policy = customTopic ? `${query} ${geography} regulation standards licensing policy` : isAI ? `${geography} national artificial intelligence strategy government AI policy regulation data protection investment` : key.includes('logistic') ? 'transport infrastructure logistics policy ports trade' : key.includes('defen') ? 'defence procurement budget indigenisation export policy' : key.includes('energy') ? 'energy policy regulation infrastructure' : `${sector} policy regulation investment`
  return { synonyms, policy }
}

function isRelevantContextItem(item: { title: string; content?: string }, sector: string, geography: string, query: string) {
  // A search query returning an item is not evidence that the item is relevant.
  // Require both sector and geography signals in the item itself before any
  // source can enter the primer, timeline, or citation list.
  const resolvedGeography = researchGeography(geography, query)
  return relevanceScore(item.title, item.content ?? '', sector, resolvedGeography, query).accepted
}

function contextCacheScope(sector: string, query: string) {
  const topic = query.trim().toLowerCase().replace(/\s+/g, ' ')
  const normalizedSector = sector.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  return topic && topic.replace(/[^a-z0-9]+/g, ' ').trim() !== normalizedSector
    ? `${sector}:topic:${createHash('sha256').update(topic).digest('hex').slice(0, 16)}`
    : sector
}

function sanitizeCachedContext(context: SectorContext, sector: string, geography: string, query: string): SectorContext {
  const sources = context.sources.filter(source => isRelevantContextItem(source, sector, geography, query))
  const allowedIds = new Set(sources.map(source => source.id))
  const primer = context.primer.map(section => ({
    ...section,
    claims: section.claims.filter(claim => claim.sourceIds.some(id => allowedIds.has(id)) && isRelevantContextItem({ title: claim.text }, sector, geography, query)),
  })).filter(section => section.claims.length > 0)
  const timeline = context.timeline.filter(item => item.tier === 'Tracked deal' || isRelevantContextItem(item, sector, geography, query))
  return { ...context, primer, sources, timeline }
}

function localQueriesFor(sector: string, geography: string, query = '') {
  const base = REGIONAL_QUERIES[geography.toLowerCase()] ?? []
  const normalized = sector.toLowerCase()
  if (/\b(?:uae|united arab emirates|dubai|abu dhabi)\b/i.test(`${query} ${geography}`)) {
    const terms = /\b(ai|artificial intelligence)\b/i.test(`${sector} ${query}`) ? ['artificial intelligence UAE investment', 'الذكاء الاصطناعي استثمار الإمارات'] : [`${sector} UAE investment company`, `${sector} استثمار الإمارات`]
    return REGIONAL_QUERIES['united arab emirates'].map((item, index) => ({ ...item, query: terms[index] ?? item.query }))
  }
  if (base.length && geography.toLowerCase() !== 'southeast asia') {
    return base.map(item => ({ ...item, query: `${item.query} ${sector} ${query}` }))
  }
  const localTerms = normalized.includes('logistic') || normalized.includes('supply chain')
    ? ['logistics freight warehousing port investment', 'logistik pergudangan pelabuhan investasi', 'logistics kho vận cảng đầu tư', 'โลจิสติกส์ คลังสินค้า ท่าเรือ ลงทุน', 'logistik gudang pelabuhan pelaburan', 'logistics warehouse port investment']
    : normalized.includes('defen') || normalized.includes('aerospace')
      ? ['defence aerospace investment', 'pertahanan dirgantara investasi', 'quốc phòng hàng không đầu tư', 'กลาโหม การบิน ลงทุน', 'pertahanan aeroangkasa pelaburan', 'defence aerospace investment']
      : normalized.includes('energy')
        ? ['energy electricity investment', 'energi listrik investasi', 'năng lượng điện đầu tư', 'พลังงาน ไฟฟ้า ลงทุน', 'tenaga elektrik pelaburan', 'energy electricity investment']
        : [`${query || sector} investment company`, `${query || sector} investasi perusahaan`, `${query || sector} đầu tư doanh nghiệp`, `${query || sector} ลงทุน บริษัท`, `${query || sector} pelaburan syarikat`, `${query || sector} investment company`]
  return base.map((item, index) => ({ ...item, query: localTerms[index] ?? item.query }))
}

async function cachedContext(sector: string, geography: string, query = ''): Promise<SectorContext | null> {
  if (!SB_URL || !SB_KEY) return null
  const key = `sector-context:${contextCacheScope(sector, query)}`
  const params = new URLSearchParams({ select: 'result,fetched_at', sector: `eq.${key}`, geography: `eq.${geography}`, limit: '1' })
  try {
    const res = await fetch(`${SB_URL}/rest/v1/market_context_cache?${params}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` }, signal: AbortSignal.timeout(1800), cache: 'no-store' })
    const rows = res.ok ? await res.json() as { result: SectorContext; fetched_at: string }[] : []
    const row = rows[0]
    return row && Date.now() - new Date(row.fetched_at).getTime() < CACHE_MAX_AGE ? row.result : null
  } catch { return null }
}

async function cacheContext(sector: string, geography: string, result: SectorContext, query = '') {
  if (!SB_URL || !SB_KEY) return
  const key = `sector-context:${contextCacheScope(sector, query)}`
  try {
    await fetch(`${SB_URL}/rest/v1/market_context_cache`, {
      method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ sector: key, geography, result, fetched_at: new Date().toISOString() }), signal: AbortSignal.timeout(1800), cache: 'no-store',
    })
  } catch { /* cache is an optimization; search results remain usable */ }
}

function collectPrimerSources(sector: string, geography: string, market: MarketContextResult | null, newsSources: ContextSource[], query = ''): IdentifiedContextSource[] {
  return [
    ...primerSources(market, geography).filter(source => source.date && source.url),
    ...newsSources.filter(source => source.date && source.url && source.content).map(source => ({ ...source, content: source.content ?? '' })),
  ].filter((source, index, all) => all.findIndex(candidate => candidate.url === source.url) === index)
    .filter(source => isRelevantContextItem(source, sector, geography, query))
    .slice(0, 18).map((source, index) => ({ ...source, id: index + 1 }))
}

async function buildPrimer(sector: string, geography: string, market: MarketContextResult | null, datedSources: IdentifiedContextSource[]): Promise<PrimerSection[]> {
  if (datedSources.length === 0) return deterministicPrimer(sector, geography, market, datedSources)
  const instructions = `Write a factual, cited sector primer for ${sector} in ${geography}. Use only the dated, relevance-checked source excerpts and benchmark values below. Return JSON only: {"sections":[{"key":"what_it_is|size_and_growth|structure|activity|drivers|risks|regulation|short_term_outlook","title":"...","claims":[{"text":"one concise factual sentence","sourceIds":[1]}]}]}. Keep sections distinct and do not repeat claims. Attribute each claim in its wording (for example, "According to [publisher], ..."). Aim for at least four sections when the sources support them. Include what happened in the last 12 months and a cautious short-term outlook based only on dated, sourced drivers, constraints and announced plans; label conditional outlook as a scenario, never as a prediction. Every claim must cite one or more valid sourceIds. If geography is a multi-country region, include country-level activity only when a supplied source supports it. Do not infer from missing data, estimate values, or state a trend without direct evidence. Never call a sector quiet or inactive. Omit unsupported claims.

Benchmarks (use only when the corresponding source excerpt supports it): ${JSON.stringify(datedSources.filter(source => source.title === 'Market size benchmark' || source.title === 'CAGR benchmark').map(source => ({ id: source.id, title: source.title, date: source.date, source: source.source, excerpt: source.content })))}
Sources: ${JSON.stringify(datedSources.map(s => ({ id: s.id, source: s.source, date: s.date, title: s.title, excerpt: (s.content ?? '').slice(0, 600) })))} `
  try {
    const raw = (await callAnalysisModel(MODELS.relevance, instructions, { label: 'primer', timeoutMs: 2_500, json: true })).replace(/^```(?:json)?\s*|\s*```$/g, '').trim()
    const parsed = JSON.parse(raw) as { sections?: PrimerSection[] }
    const seenClaims = new Set<string>()
    const sections = (parsed.sections ?? []).map(section => ({
      key: section.key,
      title: section.title,
      claims: (section.claims ?? []).filter(claim => {
        const signature = String(claim.text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
        if (!signature || seenClaims.has(signature) || /\b(?:quiet|inactive)\b/i.test(claim.text) || !claim.sourceIds?.length || !claim.sourceIds.every(id => Number.isInteger(id) && id >= 1 && id <= datedSources.length)) return false
        seenClaims.add(signature)
        return true
      }).slice(0, 4),
    })).filter(section => section.claims.length > 0 && ['what_it_is', 'size_and_growth', 'structure', 'activity', 'drivers', 'risks', 'regulation', 'short_term_outlook'].includes(section.key)).slice(0, 8)
    return sections.length ? sections : deterministicPrimer(sector, geography, market, datedSources)
  } catch (error) {
    console.warn('[sector-primer] unavailable:', error instanceof Error ? error.message : String(error))
    return deterministicPrimer(sector, geography, market, datedSources)
  }
}

function deterministicPrimer(sector: string, geography: string, market: MarketContextResult | null, sources: IdentifiedContextSource[]): PrimerSection[] {
  const sections: PrimerSection[] = []
  const size = market?.market_size
  const sizeSource = sources.find(source => source.title === 'Market size benchmark')
  if (size?.value != null && sizeSource) sections.push({
    key: 'size_and_growth', title: 'Size and growth',
    claims: [{ text: `A published benchmark reports USD ${size.value.toFixed(1)}bn for ${size.segment_scope ?? 'a segment not stated by the source'} in ${size.geography_scope ?? geography}, with market year ${size.year ?? 'not stated'} (${sizeSource.source}, published ${sizeSource.date}).`, sourceIds: [sizeSource.id] }],
  })
  const growth = market?.cagr
  const growthSource = sources.find(source => source.title === 'CAGR benchmark')
  if (growth?.value != null && growthSource) sections.push({
    key: 'short_term_outlook', title: 'Published growth outlook',
    claims: [{ text: `${growthSource.source} reports a ${growth.value.toFixed(1)}% CAGR for ${growth.segment_scope ?? 'a segment not stated by the source'} in ${growth.geography_scope ?? geography} over ${growth.period ?? 'the stated period'} (${growthSource.date}); this is a third-party market forecast, not tracked deal momentum.`, sourceIds: [growthSource.id] }],
  })
  const recentClaims = sources.filter(source => source.content?.trim()).slice(0, 4).map(source => {
    const excerpt = String(source.content).replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, 280).replace(/[.!?]+$/, '')
    return { text: `${sector} in ${geography}: according to ${source.source} (${source.date}), ${excerpt}.`, sourceIds: [source.id] }
  }).filter(claim => claim.text.length > 60)
  if (recentClaims.length) sections.push({ key: 'activity', title: 'What the dated sources report', claims: recentClaims })
  return sections
}

async function fetchIndicators(geography: string, sector: string) {
  const countries: Record<string, string> = { India: 'IND', 'United States': 'USA', 'United Kingdom': 'GBR', 'United Arab Emirates': 'ARE', Singapore: 'SGP', Indonesia: 'IDN', Vietnam: 'VNM', Thailand: 'THA', Malaysia: 'MYS', Philippines: 'PHL', Germany: 'DEU', France: 'FRA', Japan: 'JPN', 'Saudi Arabia': 'SAU', Qatar: 'QAT', Bahrain: 'BHR', Oman: 'OMN', Kuwait: 'KWT', 'South Korea': 'KOR', Brazil: 'BRA', Mexico: 'MEX' }
  const country = countries[geography]
  const region = geography.toLowerCase() === 'southeast asia'
  const countryCodes = region ? ['SGP', 'IDN', 'VNM', 'THA', 'MYS', 'PHL'] : country ? [country] : []
  if (!countryCodes.length) return []
  const normalizedSector = sector.toLowerCase()
  const definitions = normalizedSector.includes('logistic') || normalizedSector.includes('supply chain')
    ? [{ code: 'LP.LPI.OVRL.XQ', label: 'Logistics Performance Index' }, { code: 'NE.TRD.GNFS.ZS', label: 'Trade (% of GDP)' }, { code: 'IT.NET.USER.ZS', label: 'Internet use (% of population)' }]
    : normalizedSector.includes('defen') || normalizedSector.includes('aerospace')
      ? [{ code: 'MS.MIL.XPND.GD.ZS', label: 'Military expenditure (% of GDP)' }, { code: 'MS.MIL.XPND.CD', label: 'Military expenditure (current US$)' }, { code: 'TX.VAL.MRCH.CD.WT', label: 'Merchandise exports (current US$)' }]
      : normalizedSector.includes('energy')
        ? [{ code: 'EG.ELC.RNEW.ZS', label: 'Renewable electricity (% of total)' }, { code: 'EG.FEC.RNEW.ZS', label: 'Renewable energy (% of total use)' }, { code: 'EG.USE.ELEC.KH.PC', label: 'Electricity use per capita' }]
        : /\b(?:ai|artificial intelligence)\b/i.test(sector)
          ? [{ code: 'GB.XPD.RSDV.GD.ZS', label: 'Research and development expenditure (% of GDP)' }, { code: 'IT.NET.USER.ZS', label: 'Internet use (% of population)' }, { code: 'NY.GDP.MKTP.CD', label: 'GDP (current US$)' }]
          : []
  const results = await Promise.all(definitions.map(async item => {
    try {
      const response = await fetch(`https://api.worldbank.org/v2/country/${countryCodes.join(';')}/indicator/${item.code}?format=json&per_page=100&date=2015:2026`, { signal: AbortSignal.timeout(2200), next: { revalidate: 86400 } })
      const json = await response.json() as [unknown, { date: string; value: number | null; country?: { value?: string }; countryiso3code?: string }[]]
      const rows = (json?.[1] ?? []).filter(row => row.value != null)
      if (!rows.length) return null
      const values = countryCodes.map(code => {
        const row = rows.find(candidate => candidate.countryiso3code === code)
        if (!row || row.value == null) return null
        const value = item.code === 'NY.GDP.MKTP.CD' || item.code === 'MS.MIL.XPND.CD' || item.code === 'TX.VAL.MRCH.CD.WT'
          ? `$${(row.value / 1e9).toFixed(1)}bn`
          : item.code === 'EG.USE.ELEC.KH.PC' ? `${row.value.toLocaleString()} kWh/person` : `${Number.isInteger(row.value) ? row.value : row.value.toFixed(1)}${item.code === 'LP.LPI.OVRL.XQ' ? ' / 5' : '%'}`
        return { countryName: row.country?.value ?? code, value, year: row.date }
      }).filter((row): row is NonNullable<typeof row> => row !== null)
      if (!values.length) return null
      const years = values.map(row => Number(row.year)).filter(Number.isFinite)
      return {
        label: item.label,
        value: region ? values.map(row => `${row.countryName} ${row.value}`).join(' · ') : values[0].value,
        year: region && years.length ? `Latest by country (${Math.min(...years)}–${Math.max(...years)})` : values[0].year,
        geography: region ? 'Southeast Asia · country values shown individually' : geography,
        source: 'World Bank',
        url: `https://data.worldbank.org/indicator/${item.code}?locations=${countryCodes.join(',')}`,
      }
    } catch { return null }
  }))
  return results.filter((item): item is NonNullable<typeof item> => item !== null).slice(0, 4)
}

function classifyPolicy(title: string) {
  const text = title.toLowerCase()
  return /budget|appropriation|spending|outlay/.test(text) ? 'Budget'
    : /procure|tender|contract|order/.test(text) ? 'Procurement'
      : /export/.test(text) ? 'Exports'
        : /fd i|foreign investment|regulat|rule|law|policy/.test(text) ? 'FDI/Regulation'
          : 'Indigenisation'
}

export async function getSectorContext(params: {
  sector: string
  geography: string
  query?: string
  market: MarketContextResult | null
  trackedDeals: { title: string; url: string; published_date: string; source: string }[]
  regionalDeals?: { title: string; url: string; published_date: string; source: string }[]
  policyItems?: ContextPolicyItem[]
  filingItems?: ContextLaneItem[]
  startupItems?: ContextLaneItem[]
}): Promise<SectorContext> {
  const searchGeography = researchGeography(params.geography, params.query)
  const profile = queryProfile(params.sector, searchGeography, params.query)
  const cached = await cachedContext(params.sector, searchGeography, params.query ?? '')
  if (cached) {
    const safeCached = sanitizeCachedContext(cached, params.sector, searchGeography, params.query ?? '')
    const nowMs = Date.now() - 2 * 365 * 24 * 60 * 60 * 1000
    const tracked = params.trackedDeals.filter(item => new Date(item.published_date).getTime() >= nowMs).map(item => ({ title: item.title, url: item.url, source: item.source || hostName(item.url), date: item.published_date.slice(0, 10), tier: 'Tracked deal' as const }))
    const regionalDeals = (params.regionalDeals ?? []).filter(item => new Date(item.published_date).getTime() >= nowMs).map(item => ({ title: item.title, url: item.url, source: item.source || hostName(item.url), date: item.published_date.slice(0, 10), tier: 'Regional context' as const, tag: 'Regional deal' }))
    const policy = (params.policyItems ?? []).filter(item => item.title && item.url && item.source && Number.isFinite(new Date(item.published_date).getTime())).map(item => ({ title: item.title, url: item.url, source: item.source, date: item.published_date.slice(0, 10), tier: 'Regional context' as const, tag: item.tag || classifyPolicy(item.title) }))
    const laneItems = [...(params.filingItems ?? []).map(item => ({ ...item, tag: 'Filing' })), ...(params.startupItems ?? []).map(item => ({ ...item, tag: 'Startup tracker' }))]
      .filter(item => item.title && item.url && item.source && Number.isFinite(new Date(item.published_date).getTime()))
      .map(item => ({ title: item.title, url: item.url, source: item.source, date: item.published_date.slice(0, 10), tier: 'Regional context' as const, tag: item.tag }))
    return { ...safeCached, timeline: [...tracked, ...regionalDeals, ...policy, ...laneItems, ...safeCached.timeline.filter(item => item.tier !== 'Tracked deal')].filter((item, index, all) => all.findIndex(candidate => candidate.url === item.url) === index).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 15) }
  }

  const steps: string[] = ['tracked sources (90d)']
  const now = new Date()
  const after = new Date(now); after.setFullYear(after.getFullYear() - 2)
  const before = new Date(now); before.setDate(before.getDate() - 90)
  const time = `after:${after.toISOString().slice(0, 10)} before:${before.toISOString().slice(0, 10)}`
  const region = searchGeography.toLowerCase() === 'southeast asia' ? 'ASEAN Asia Pacific' : searchGeography
  let news: FeedNews[] = []
  let searchedQueryCount = 0
  const merge = (...batches: Awaited<ReturnType<typeof googleNews>>[]) => {
    const seen = new Set<string>()
    return batches.flat().filter(item => {
      if (!item.url || seen.has(item.url)) return false
      seen.add(item.url); return true
    })
  }
  const mergeTagged = (existing: FeedNews[], incoming: FeedNews[], tier: 'Regional context' | 'Adjacent context') => {
    const priorUrls = new Set(existing.map(item => item.url))
    return [...existing, ...incoming.filter(item => !priorUrls.has(item.url)).map(item => ({ ...item, tier }))]
  }

  // Tracked deal records are step one (90 days, exact geography). Keep the
  // wider background search separate so none of it can affect classification.
  const trackedRecentCount = params.trackedDeals.filter(item => {
    const date = new Date(item.published_date).getTime()
    return Number.isFinite(date) && date >= before.getTime() && date <= now.getTime()
  }).length
  if (trackedRecentCount >= 5) {
    steps.push('widening stopped (5+ exact-geography tracked items)')
  } else {
  const exact = await Promise.all([
    googleNews(`${params.sector} ${searchGeography} ${time}`, 'en-US', 'US', 'US:en'),
    googleNews(`${params.sector} ${searchGeography} ${profile.policy} ${time}`, 'en-US', 'US', 'US:en'),
  ])
  searchedQueryCount += 2
  steps.push('same sources (12–24 months)')
  news = mergeTagged(news, merge(...exact), 'Regional context')
  if (news.length < 5) {
    const wide = await Promise.all([
      googleNews(`${params.sector} ${searchGeography} deals funding acquisition ${time}`, 'en-US', 'US', 'US:en'),
      googleNews(`${params.sector} ${searchGeography} ${profile.synonyms} ${time}`, 'en-US', 'US', 'US:en'),
    ])
    searchedQueryCount += 2; news = merge(news, ...wide)
  }
  if (news.length < 5) {
    steps.push('parent region')
    const regionalCountries = searchGeography.toLowerCase() === 'southeast asia'
      ? ['Singapore', 'Indonesia', 'Vietnam', 'Thailand', 'Malaysia', 'Philippines']
      : searchGeography.toLowerCase() === 'middle east'
        ? ['United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Bahrain', 'Oman', 'Kuwait']
        : []
    const regionalQueries = [
      googleNews(`${params.sector} ${region} ${profile.synonyms} investment funding acquisition ${time}`, 'en-US', 'US', 'US:en'),
      ...regionalCountries.map(country => googleNews(`${params.sector} ${country} company investment acquisition policy ${time}`, 'en-US', 'US', 'US:en')),
    ]
    const domains = OFFICIAL_POLICY_DOMAINS[searchGeography.toLowerCase()] ?? OFFICIAL_POLICY_DOMAINS[params.geography.toLowerCase()] ?? []
    steps.push(domains.length ? 'official regional policy sources' : 'official-source search')
    const officialQueries = domains.length
      ? domains.slice(0, 4).map(domain => googleNews(`site:${domain} ${params.sector} policy investment procurement budget ${time}`, 'en-US', 'US', 'US:en'))
      : [googleNews(`site:gov ${params.sector} ${params.geography} policy investment procurement budget ${time}`, 'en-US', 'US', 'US:en')]
    const [official, regional] = await Promise.all([
      Promise.all(officialQueries),
      Promise.all(regionalQueries),
    ])
    searchedQueryCount += regional.length + official.length
    const officialItems = merge(...official).map(item => ({ ...item, tag: domains.length ? undefined : 'Official source' }))
    news = mergeTagged(news, [...merge(...regional), ...officialItems], 'Regional context')
  }
  if (news.length < 5) {
    steps.push('adjacent sub-sectors and synonyms')
    const adjacent = await googleNews(`${profile.synonyms} ${searchGeography} ${time}`, 'en-US', 'US', 'US:en')
    searchedQueryCount++; news = mergeTagged(news, adjacent, 'Adjacent context')
  }
  if (news.length < 5) {
    steps.push('company-level news')
    const companies = params.trackedDeals.slice(0, 4).map(deal => deal.title.split(/\b(?:acquires?|acquired|raises?|raised|for|to)\b/i)[0].trim()).filter(name => name.length > 2).slice(0, 3)
    const batches = await Promise.all(companies.length
      ? companies.map(name => googleNews(`"${name}" ${time}`, 'en-US', 'US', 'US:en'))
      : [googleNews(`${params.sector} largest companies ${params.geography} news ${time}`, 'en-US', 'US', 'US:en')])
    searchedQueryCount += batches.length; news = mergeTagged(news, merge(...batches), 'Regional context')
  }
  if (news.length < 5) {
    const localQueries = localQueriesFor(params.sector, searchGeography, params.query)
    if (localQueries.length) {
      steps.push('local-language queries')
      const local = await Promise.all(localQueries.map(item => googleNews(`${item.query} ${time}`, item.lang, item.country, item.edition)))
      searchedQueryCount += localQueries.length; news = mergeTagged(news, merge(...local), 'Regional context')
    }
  }
  }

  const oldestAllowed = after.getTime()
  const tracked: ContextTimelineItem[] = params.trackedDeals.filter(item => {
    const date = new Date(item.published_date).getTime()
    return Number.isFinite(date) && date >= oldestAllowed && date <= now.getTime()
  }).map(item => ({ title: item.title, url: item.url, source: item.source || hostName(item.url), date: item.published_date.slice(0, 10), tier: 'Tracked deal' }))
  const regionalDeals: ContextTimelineItem[] = (params.regionalDeals ?? []).filter(item => {
    const date = new Date(item.published_date).getTime()
    return Boolean(item.title && item.url && date >= oldestAllowed && date <= now.getTime())
  }).map(item => ({ title: item.title, url: item.url, source: item.source || hostName(item.url), date: item.published_date.slice(0, 10), tier: 'Regional context', tag: 'Regional deal' }))
  const timelineNews: ContextTimelineItem[] = news.filter(item => isRelevantContextItem(item, params.sector, searchGeography, params.query ?? '')).filter(item => {
    const date = new Date(item.date).getTime()
    return Number.isFinite(date) && date >= oldestAllowed && date <= now.getTime()
  }).slice(0, 12).map(item => ({ ...item, tier: item.tier ?? 'Regional context', tag: item.tag ?? (/policy|budget|government|ministry|regulation|procurement|port|infrastructure/i.test(item.title) ? classifyPolicy(item.title) : item.tier ?? 'Regional context') }))

  const policyTimeline: ContextTimelineItem[] = (params.policyItems ?? []).filter(item => item.title && item.url && item.source && isRelevantContextItem(item, params.sector, searchGeography, params.query ?? '') && Number.isFinite(new Date(item.published_date).getTime()))
    .map(item => ({ title: item.title, url: item.url, source: item.source, date: item.published_date.slice(0, 10), tier: 'Regional context', tag: item.tag || classifyPolicy(item.title) }))

  const laneTimeline: ContextTimelineItem[] = [...(params.filingItems ?? []).map(item => ({ ...item, tag: 'Filing' })), ...(params.startupItems ?? []).map(item => ({ ...item, tag: 'Startup tracker' }))]
    .filter(item => item.title && item.url && item.source && isRelevantContextItem(item, params.sector, searchGeography, params.query ?? '') && Number.isFinite(new Date(item.published_date).getTime()))
    .map(item => ({ title: item.title, url: item.url, source: item.source, date: item.published_date.slice(0, 10), tier: 'Regional context', tag: item.tag }))

  const contextSources = params.market?.research_sources ?? []
  if (contextSources.length) steps.push('benchmarks and market research')
  if (params.filingItems?.length) steps.push('exchange filings')
  if (params.startupItems?.length) steps.push('startup funding trackers')
  const newsSources = [...timelineNews, ...policyTimeline, ...laneTimeline].map(item => ({ title: item.title, url: item.url, source: item.source, date: item.date, content: item.content }))
  const sources = collectPrimerSources(params.sector, searchGeography, params.market, newsSources, params.query ?? '')
  const [primer, indicators] = await Promise.all([
    buildPrimer(params.sector, searchGeography, params.market, sources),
    fetchIndicators(searchGeography, params.sector),
  ])
  if (indicators.length) steps.push('public indicators')
  const externalCount = timelineNews.length + policyTimeline.length + laneTimeline.length
  const laneTag = externalCount ? `${externalCount} regional/adjacent items` : 'no regional/adjacent items'
  const searchSummary = `Searched: ${steps.join(', ')}. Found ${laneTag}.${searchedQueryCount ? ` ${searchedQueryCount} free RSS queries.` : ''}`
  const result = { primer, sources, timeline: [...tracked, ...regionalDeals, ...timelineNews, ...policyTimeline, ...laneTimeline].filter((item, index, all) => all.findIndex(candidate => candidate.url === item.url) === index).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 15), searchSummary, searchedSteps: steps, indicators }
  void cacheContext(params.sector, searchGeography, result, params.query ?? '')
  return result
}

export function primerSources(market: MarketContextResult | null, geography = '') {
  const rows = [...(market?.research_sources ?? [])]
  if (market?.market_size.value != null && market.market_size.source_url) rows.push({ title: 'Market size benchmark', url: market.market_size.source_url, source: market.market_size.source_name ?? hostName(market.market_size.source_url), date: market.market_size.publication_date ?? null, content: `${market.market_size.segment_scope ?? 'Segment scope not stated'} market size: ${market.market_size.value} billion USD for ${market.market_size.geography_scope ?? (geography || 'the stated geography')}, market year ${market.market_size.year ?? 'not stated'}` })
  if (market?.cagr.value != null && market.cagr.source_url) rows.push({ title: 'CAGR benchmark', url: market.cagr.source_url, source: market.cagr.source_name ?? hostName(market.cagr.source_url), date: market.cagr.publication_date ?? null, content: `${market.cagr.segment_scope ?? 'Segment scope not stated'} CAGR: ${market.cagr.value}% over ${market.cagr.period ?? 'the stated period'} for ${market.cagr.geography_scope ?? (geography || 'the stated geography')}` })
  return rows.filter(source => source.date && source.url).map((source, index) => ({ id: index + 1, ...source, date: source.date as string }))
}

export function fallbackSectorContext(params: {
  sector: string
  geography: string
  market: MarketContextResult | null
  trackedDeals: { title: string; url: string; published_date: string; source: string }[]
}): SectorContext {
  const sources = primerSources(params.market, params.geography)
    .filter(source => source.date && /\b20\d{2}(?:\s*[-–]\s*20\d{2})?\b/.test(source.date) && source.url)
    .filter((source, index, all) => all.findIndex(candidate => candidate.url === source.url) === index)
    .slice(0, 18)
    .map((source, index) => ({ id: index + 1, title: source.title, url: source.url, source: source.source, date: source.date, content: source.content }))
  const sections: PrimerSection[] = []
  const size = params.market?.market_size
  const sizeSource = sources.find(source => source.title === 'Market size benchmark')
  if (size?.value != null && sizeSource) sections.push({
    key: 'size_and_growth', title: 'Size and growth',
    claims: [{ text: `A published benchmark reports USD ${size.value.toFixed(1)}bn for ${size.segment_scope ?? 'a segment not stated by the source'} in ${size.geography_scope ?? params.geography}, with market year ${size.year ?? 'not stated'}.`, sourceIds: [sizeSource.id] }],
  })
  const cagr = params.market?.cagr
  const cagrSource = sources.find(source => source.title === 'CAGR benchmark')
  if (cagr?.value != null && cagrSource && cagr.period && /\b20\d{2}(?:\s*[-–]\s*20\d{2})?\b/.test(cagr.period)) sections.push({
    key: 'short_term_outlook', title: 'Published growth outlook',
    claims: [{ text: `A research source projects ${cagr.value.toFixed(1)}% CAGR for ${cagr.segment_scope ?? 'a segment not stated by the source'} in ${cagr.geography_scope ?? params.geography} over ${cagr.period ?? 'its stated forecast period'}; this is a third-party market forecast, not confirmation of tracked deal momentum.`, sourceIds: [cagrSource.id] }],
  })
  const now = Date.now() + 24 * 60 * 60 * 1000
  const twoYearsAgo = now - 2 * 365 * 24 * 60 * 60 * 1000
  const timeline = params.trackedDeals.filter(item => {
    const date = new Date(item.published_date).getTime()
    return item.title && item.url && Number.isFinite(date) && date >= twoYearsAgo && date <= now
  }).map(item => ({ title: item.title, url: item.url, source: item.source || hostName(item.url), date: item.published_date.slice(0, 10), tier: 'Tracked deal' as const }))
  return {
    primer: sections,
    sources,
    timeline,
    searchSummary: 'Searched: tracked sources (90d). Background source search did not finish for this run; only sourced benchmarks and tracked deals are shown.',
    searchedSteps: ['tracked sources (90d)', 'background search timed out'],
    indicators: [],
  }
}
