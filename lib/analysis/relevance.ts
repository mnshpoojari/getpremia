import { relevanceScore, tagDealScope } from './core.js'

export type ItemRelevanceResult = {
  url: string
  title: string
  is_sector_match: boolean
  is_geography_match: boolean
  confidence: number
  reason: string
  target_geography?: string
  target_sector?: string
  producer?: 'llm' | 'heuristic' | 'unavailable'
}

export type RelevanceItem = { title: string; url: string }
export type RelevanceMode = 'deal' | 'mention'

const GEO_STOP_TERMS = new Set([
  'india', 'china', 'united', 'states', 'kingdom', 'europe', 'middle',
  'east', 'southeast', 'asia', 'africa', 'japan', 'brazil', 'germany',
  'france', 'australia', 'singapore', 'indonesia', 'thailand', 'vietnam',
  'malaysia', 'saudi', 'arabia', 'emirates', 'north', 'south', 'west',
])

export function inferDealTargetText(title: string): string | null {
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

export function heuristicItemRelevance(
  title: string,
  url: string,
  sector: string,
  geography: string,
  rawQuery: string,
  mode: RelevanceMode = 'deal',
): ItemRelevanceResult {
  const queryTerms = rawQuery.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter(word => word.length > 2 && !GEO_STOP_TERMS.has(word))
  const text = title.toLowerCase()
  const targetText = mode === 'deal' ? inferDealTargetText(title) : null
  const lexical = relevanceScore(title, '', sector, geography, rawQuery)
  const targetLexical = targetText ? relevanceScore(targetText, '', sector, geography, rawQuery) : lexical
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

export function buildHeuristicRelevanceMap(
  items: RelevanceItem[],
  sector: string,
  geography: string,
  rawQuery: string,
  mode: RelevanceMode = 'deal',
): Map<string, ItemRelevanceResult> {
  return new Map(items.map(item => {
    const result = heuristicItemRelevance(item.title, item.url || item.title, sector, geography, rawQuery, mode)
    return [item.url || item.title, {
      ...result,
      producer: 'heuristic',
      reason: `Heuristic relevance fallback after model failure: ${result.reason}`,
    }]
  }))
}

export function isCoreDealRelevant(match: ItemRelevanceResult | undefined, sector: string, geography: string): boolean {
  if (!match) return false
  const tags = tagDealScope({
    sector,
    geography,
    targetSector: match.target_sector,
    targetGeography: match.target_geography,
    sectorMatchHint: match.is_sector_match,
  })
  return Boolean(match.is_sector_match && match.is_geography_match && match.confidence >= 0.68 && tags.is_core)
}
