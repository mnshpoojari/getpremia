export const ANALYSIS_RULES = Object.freeze({
  MIN_CORE_DEALS_FOR_DIRECTIONAL: 2,
  MIN_CORE_DEALS_FOR_STRONGER_STAGE: 3,
  MIN_DISTINCT_PUBLISHERS: 2,
  MIN_MONTHS_ACTIVE: 1,
  MIN_WIDENED_ITEMS_FOR_EARLY_SIGNAL: 1,
  MIN_DEALS_FOR_CHART: 3,
  MIN_RELEVANCE_SCORE: 2,
  MAX_STORED_RELEVANCE_ITEMS: 160,
  RELEVANCE_BATCH_SIZE: 40,
  RELEVANCE_BATCH_CONCURRENCY: 4,
})

const SECTORS = [
  { name: 'AI & Data Infrastructure', terms: ['artificial intelligence', 'generative ai', 'machine learning', 'large language model', 'llm', 'data center', 'data centre', 'sovereign ai', 'ai'] },
  { name: 'Fintech', terms: ['fintech', 'financial technology', 'digital banking', 'payments', 'neobank', 'bnpl'] },
  { name: 'Climate Infrastructure', terms: ['climate tech', 'climate technology', 'climate infrastructure', 'carbon capture', 'decarbonisation', 'decarbonization'] },
  { name: 'Logistics & Supply Chain', terms: ['logistics', 'supply chain', 'freight forwarding', 'warehousing', 'cold chain', 'last mile', '3pl'] },
  { name: 'Defence & Aerospace', terms: ['defence', 'defense', 'aerospace', 'military technology', 'defence tech', 'defense tech'] },
  { name: 'Energy', terms: ['renewable energy', 'clean energy', 'energy', 'solar power', 'wind power', 'energy storage'] },
  { name: 'Healthcare IT', terms: ['healthcare it', 'healthtech', 'health tech', 'digital health', 'medical technology'] },
  { name: 'B2B SaaS', terms: ['b2b saas', 'enterprise software', 'software as a service', 'saas'] },
  { name: 'Consumer Tech', terms: ['consumer tech', 'consumer technology', 'consumer internet'] },
  { name: 'Industrial Tech', terms: ['industrial tech', 'industrial technology', 'advanced manufacturing', 'industry 4.0'] },
  { name: 'Real Estate', terms: ['real estate', 'property', 'commercial property'] },
  { name: 'Media & Entertainment', terms: ['media and entertainment', 'media & entertainment', 'entertainment', 'streaming'] },
  { name: 'Retail & Consumer', terms: ['retail', 'consumer goods', 'e-commerce', 'ecommerce'] },
  { name: 'Education Tech', terms: ['education tech', 'edtech', 'education technology', 'learning technology'] },
  { name: 'Agriculture Tech', terms: ['agriculture tech', 'agriculture technology', 'agritech', 'agtech', 'agricultural technology'] },
  { name: 'Robotics', terms: ['robotics', 'robot', 'automation'] },
  { name: 'Semiconductors', terms: ['semiconductor', 'semiconductors', 'chipmaking', 'chips'] },
  { name: 'Cybersecurity', terms: ['cybersecurity', 'cyber security', 'information security'] },
  { name: 'Financial Services', terms: ['financial services', 'banking', 'wealth management', 'insurance'] },
]

const GEOGRAPHIES = /** @type {[string, string[]][]} */ ([
  ['United Arab Emirates', ['united arab emirates', 'uae', 'emirates', 'dubai', 'abu dhabi']],
  ['United States', ['united states', 'u.s.', 'usa', 'us', 'america']],
  ['United Kingdom', ['united kingdom', 'uk', 'britain', 'england']],
  ['Southeast Asia', ['southeast asia', 'south east asia', 'asean']],
  ['Middle East', ['middle east', 'mena', 'gcc', 'gulf', 'united arab emirates', 'uae', 'dubai', 'abu dhabi', 'saudi arabia', 'qatar', 'bahrain', 'oman', 'kuwait', 'israel']],
  ['Latin America', ['latin america', 'latam']],
  ['South Africa', ['south africa']],
  ['Saudi Arabia', ['saudi arabia', 'ksa', 'saudi']],
  ['South Korea', ['south korea', 'korea']],
  ['New Zealand', ['new zealand']],
  ['Hong Kong', ['hong kong']],
  ['United Arab Emirates', ['uae']],
  ['India', ['india']], ['Singapore', ['singapore']], ['Germany', ['germany']], ['France', ['france']],
  ['Australia', ['australia']], ['China', ['china']], ['Japan', ['japan']], ['Brazil', ['brazil']],
  ['Mexico', ['mexico']], ['Colombia', ['colombia']], ['Canada', ['canada']], ['Kenya', ['kenya']],
  ['Nigeria', ['nigeria']], ['Indonesia', ['indonesia']], ['Vietnam', ['vietnam']], ['Thailand', ['thailand']],
  ['Malaysia', ['malaysia']], ['Philippines', ['philippines']], ['Taiwan', ['taiwan']], ['Turkey', ['turkey', 'türkiye']],
  ['Pakistan', ['pakistan']], ['Bangladesh', ['bangladesh']], ['Israel', ['israel']], ['Qatar', ['qatar']],
  ['Egypt', ['egypt']], ['Ghana', ['ghana']], ['Ireland', ['ireland']], ['Spain', ['spain']],
  ['Italy', ['italy']], ['Netherlands', ['netherlands']], ['Sweden', ['sweden']], ['Switzerland', ['switzerland']],
  ['Poland', ['poland']], ['Argentina', ['argentina']], ['Chile', ['chile']], ['Peru', ['peru']],
  ['Africa', ['africa', 'nigeria', 'kenya', 'south africa', 'ghana', 'egypt']], ['Europe', ['europe', 'united kingdom', 'uk', 'germany', 'france', 'ireland', 'spain', 'italy', 'netherlands', 'sweden', 'switzerland', 'poland']],
  ['Asia Pacific', ['asia pacific', 'apac', 'southeast asia', 'india', 'china', 'japan', 'taiwan', 'south korea', 'singapore', 'indonesia', 'vietnam', 'thailand', 'malaysia', 'philippines', 'australia']],
  ['North America', ['north america', 'united states', 'usa', 'us', 'canada', 'mexico']], ['Global', ['global', 'worldwide']],
])

const norm = value => String(value ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
const hasTerm = (text, term) => (` ${norm(text)} `).includes(` ${norm(term)} `)
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function parseAnalysisQuery(query) {
  const text = norm(query)
  const sector = SECTORS.find(item => item.terms.some(term => hasTerm(text, term)))
  const geography = GEOGRAPHIES.find(([, terms]) => terms.some(term => hasTerm(text, term)))
  const subSector = sector ? sector.terms.find(term => hasTerm(text, term)) ?? '' : ''
  const geographyTerm = geography?.[1].find(term => hasTerm(text, term))
  const topic = String(query ?? '')
    .replace(geographyTerm ? new RegExp(`\\b${escapeRegExp(geographyTerm)}\\b`, 'ig') : /$^/, ' ')
    .replace(/\b(?:search|find|analy[sz]e|analysis|please|the|in|of|for|within|across|sector|industry|market)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return {
    sector: sector?.name ?? 'Other',
    geography: geography?.[0] ?? 'Other',
    scope: sector && geography ? 'sector-geography' : sector ? 'sector-only' : geography ? 'geography-only' : 'unresolved',
    sub_sector: sector ? subSector : '',
    raw_query: topic || geography?.[0] || String(query ?? '').slice(0, 60),
    provided_terms: String(query ?? '').match(/[\p{L}\p{N}]+/gu) ?? [],
  }
}

export function relevanceScore(title, snippet, sector, geography, searchTopic = '') {
  const text = `${title ?? ''} ${snippet ?? ''}`
  const profile = SECTORS.find(item => item.name === sector)
  const topic = norm(searchTopic)
  const customTopic = topic && topic !== norm(sector)
  const topicTerms = topic.split(/\s+/).filter(term => term.length > 2 && !['the', 'and', 'for', 'with', 'from', 'sector', 'industry', 'market'].includes(term))
  const sectorHit = customTopic && topicTerms.length
    ? topicTerms.every(term => hasTerm(text, term))
    : profile?.terms.some(term => hasTerm(text, term)) || (sector === 'Other' && hasTerm(text, title ?? ''))
  const geoAliases = GEOGRAPHIES.find(([name]) => name === geography)?.[1] ?? [geography]
  const geoHit = geography === 'Other' || geoAliases.some(term => hasTerm(text, term))
  return { score: Number(Boolean(sectorHit)) + Number(Boolean(geoHit)), sectorHit: Boolean(sectorHit), geoHit: Boolean(geoHit), accepted: Boolean(sectorHit && geoHit) }
}

export function tagDealScope(params = {}) {
  const { sector = 'Other', geography = 'Other', targetSector, targetGeography, investorGeography, outbound = false, sectorMatchHint = false } = params
  const sectorProfile = SECTORS.find(item => item.name === sector)
  const normalizedTargetSector = norm(targetSector)
  const sectorMatch = sector === 'Other'
    ? Boolean(sectorMatchHint)
    : Boolean(normalizedTargetSector && (normalizedTargetSector === norm(sector) || (sectorProfile?.terms ?? []).some(term => normalizedTargetSector.includes(norm(term)))))
  const targetGeo = norm(targetGeography)
  const requestedAliases = GEOGRAPHIES.find(([name]) => name === geography)?.[1] ?? [geography]
  const targetLocationMatch = geography === 'Other' || requestedAliases.some(term => targetGeo.includes(norm(term)))
  const outboundMatch = !targetLocationMatch && requestedAliases.some(term => norm(investorGeography).includes(norm(term)))
  return {
    investor_geography: investorGeography ?? null,
    target_geography: targetGeography ?? null,
    target_sector: targetSector ?? null,
    is_outbound: Boolean(outbound && outboundMatch),
    is_adjacent: Boolean(targetLocationMatch && !sectorMatch),
    is_core: Boolean(sectorMatch && (targetLocationMatch || outbound && outboundMatch)),
  }
}

const PARENT_REGIONS = Object.freeze({
  'United Arab Emirates': 'Middle East', 'Saudi Arabia': 'Middle East', Qatar: 'Middle East', Bahrain: 'Middle East', Oman: 'Middle East', Kuwait: 'Middle East', Israel: 'Middle East',
  Singapore: 'Southeast Asia', Indonesia: 'Southeast Asia', Vietnam: 'Southeast Asia', Thailand: 'Southeast Asia', Malaysia: 'Southeast Asia', Philippines: 'Southeast Asia',
  India: 'Asia Pacific', China: 'Asia Pacific', Japan: 'Asia Pacific', Taiwan: 'Asia Pacific', 'South Korea': 'Asia Pacific', Australia: 'Asia Pacific', 'New Zealand': 'Asia Pacific',
  Kenya: 'Africa', Nigeria: 'Africa', 'South Africa': 'Africa', Ghana: 'Africa', Egypt: 'Africa',
  Brazil: 'Latin America', Mexico: 'Latin America', Colombia: 'Latin America', Argentina: 'Latin America', Chile: 'Latin America', Peru: 'Latin America',
  Germany: 'Europe', France: 'Europe', 'United Kingdom': 'Europe', Ireland: 'Europe', Spain: 'Europe', Italy: 'Europe', Netherlands: 'Europe', Sweden: 'Europe', Switzerland: 'Europe', Poland: 'Europe',
  'United States': 'North America', Canada: 'North America',
})

export function parentGeography(geography) {
  return PARENT_REGIONS[geography] ?? null
}

export function getWideningTierCounts({ core90d = 0, core180d = 0, core12m = 0, widenedSector12m = 0, regionalDeals12m = 0, regional12m = 0, adjacent12m = 0 } = {}) {
  return { core90d, core180d, core12m, widenedSector12m, regionalDeals12m, regional12m, adjacent12m }
}

export function classifyAnalysis(evidence, rules = ANALYSIS_RULES) {
  const core90 = evidence.core90d ?? 0
  const core180 = evidence.core180d ?? core90
  const core12m = evidence.core12m ?? core180
  const widenedSector = evidence.widenedSector12m ?? 0
  const regionalDeals = evidence.regionalDeals12m ?? 0
  const regional = evidence.regional12m ?? 0
  const adjacent = evidence.adjacent12m ?? 0
  // Context articles and policy items can help explain the sector but are not
  // deal evidence. Only tracked or explicitly widened deal records can turn a
  // no-deal page into an early signal.
  const widenedCount = Math.max(core180, core12m, widenedSector, regionalDeals)
  const scope = core90 >= rules.MIN_CORE_DEALS_FOR_DIRECTIONAL ? 'core-90d'
    : core180 >= rules.MIN_CORE_DEALS_FOR_DIRECTIONAL ? 'core-180d'
      : core12m >= rules.MIN_CORE_DEALS_FOR_DIRECTIONAL ? 'core-12m'
        : widenedSector > 0 ? 'widened-sector-12m' : regionalDeals > 0 ? 'regional-deals-12m' : regional > 0 ? 'regional-12m' : adjacent > 0 ? 'adjacent-12m' : 'insufficient'
  const direction = core90 >= rules.MIN_CORE_DEALS_FOR_DIRECTIONAL
    ? (evidence.corePrior90d != null && core90 > evidence.corePrior90d ? 'Accelerating' : evidence.corePrior90d != null && core90 < evidence.corePrior90d ? 'Cooling' : 'Steady')
    : widenedCount >= rules.MIN_WIDENED_ITEMS_FOR_EARLY_SIGNAL ? 'Early signal (limited data)' : 'Insufficient Data'
  const strength = core90 >= 5 && (evidence.coreSources ?? 0) >= rules.MIN_DISTINCT_PUBLISHERS ? 'High'
    : core90 >= rules.MIN_CORE_DEALS_FOR_DIRECTIONAL && (evidence.coreSources ?? 0) >= rules.MIN_DISTINCT_PUBLISHERS ? 'Medium' : 'Low'
  const earlyBasis = core180 > core90 ? 'core-180d'
    : core12m > core180 ? 'core-12m'
      : widenedSector > 0 ? 'widened-sector-12m'
        : regionalDeals > 0 ? 'regional-deals-12m' : 'core-90d-subthreshold'
  const rule = direction === 'Early signal (limited data)' ? `early-signal-${earlyBasis}`
    : scope === 'insufficient' ? 'no-relevant-items-after-widening'
      : `${scope}-core-threshold`
  return { direction, strength, scope, widenedCount, rule }
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`
}

export function buildThinDataPremiaRead(analysis) {
  const { sector, geography } = analysis.query
  const focus = analysis.query.raw_query || analysis.query.sub_sector || sector
  const { core90d, core12m } = analysis.counts
  const threshold = analysis.rules.MIN_CORE_DEALS_FOR_DIRECTIONAL
  const verdict = analysis.classification.direction === 'Early signal (limited data)'
    ? `That is an early signal only: the 90-day directional threshold is ${threshold} deals.`
    : core90d >= threshold
      ? `That supports a directional call: the 90-day threshold is ${threshold} deals.`
      : `That is insufficient evidence for a directional call: the 90-day threshold is ${threshold} deals.`
  return `Tracked sources show ${pluralize(core90d, 'deal')} in the last 90 days for ${focus} in ${geography}, and ${pluralize(core12m, 'deal')} in the last 12 months. ${verdict}`
}

/** @param {string} text @param {Record<string, number>} counts @param {Record<string, number>} rules @param {string|string[]} [scopeText] */
export function validateNarrativeCounts(text, counts, rules, scopeText = '') {
  const failures = []
  const value = String(text ?? '')
  const allowedSpans = []
  const windows = [
    { label: '90-day', field: 'core90d', pattern: /(\d+)\s+(?:(?:core|tracked)\s+)?deals?\s+(?:in|over)\s+(?:the\s+)?(?:last\s+)?90 days\b/ig },
    { label: '12-month', field: 'core12m', pattern: /(\d+)\s+(?:(?:core|tracked)\s+)?deals?\s+(?:in|over)\s+(?:the\s+)?(?:last\s+)?12 months\b/ig },
  ]
  for (const window of windows) {
    const matches = Array.from(value.matchAll(window.pattern))
    if (matches.length === 0) failures.push(`${window.label} narrative count is missing`)
    for (const match of matches) {
      allowedSpans.push([match.index ?? 0, (match.index ?? 0) + match[0].length])
      if (Number(match[1]) !== counts?.[window.field]) failures.push(`${window.label} narrative count does not match Analysis.${window.field}`)
    }
  }
  const thresholdPattern = /(?:90-day directional threshold|90-day threshold) is (\d+) deals\b/i
  const thresholdMatch = value.match(thresholdPattern)
  if (!thresholdMatch) failures.push('directional threshold is missing')
  else {
    const thresholdStart = thresholdMatch.index ?? 0
    allowedSpans.push([thresholdStart, thresholdStart + thresholdMatch[0].length])
    if (Number(thresholdMatch[1]) !== rules?.MIN_CORE_DEALS_FOR_DIRECTIONAL) failures.push('directional threshold does not match Analysis.rules.MIN_CORE_DEALS_FOR_DIRECTIONAL')
  }
  const scopeSpans = []
  for (const scopePart of (Array.isArray(scopeText) ? scopeText : [scopeText]).filter(Boolean)) {
    let from = 0
    while ((from = value.indexOf(String(scopePart), from)) >= 0) {
      scopeSpans.push([from, from + String(scopePart).length])
      from += String(scopePart).length
    }
  }
  for (const number of value.matchAll(/\b\d+(?:\.\d+)?\b/g)) {
    const start = number.index ?? 0
    if (!allowedSpans.some(([rangeStart, rangeEnd]) => start >= rangeStart && start < rangeEnd) && !scopeSpans.some(([rangeStart, rangeEnd]) => start >= rangeStart && start < rangeEnd)) {
      failures.push(`unvalidated narrative number ${number[0]} is not sourced from Analysis.counts or Analysis.rules`)
    }
  }
  return { valid: failures.length === 0, failures }
}

export function resultsSectionState({ loaded, hasData }) {
  if (!loaded) return 'loading'
  return hasData ? 'loaded' : 'insufficient'
}

export function citedBackgroundSources(context) {
  const citedIds = new Set((context?.primer ?? []).flatMap(section => (section.claims ?? []).flatMap(claim => claim.sourceIds ?? [])))
  const seenUrls = new Set()
  return (context?.sources ?? []).filter(source => {
    if (!citedIds.has(source.id) || !source.source?.trim() || !source.date?.trim() || !source.url?.trim() || !source.title?.trim()) return false
    try {
      const url = new URL(source.url)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false
    } catch {
      return false
    }
    if (seenUrls.has(source.url)) return false
    seenUrls.add(source.url)
    return true
  })
}

export function validateAnalysis(analysis) {
  const failures = []
  const evidence = analysis?.evidence ?? {}
  if (!analysis?.query?.sector || !analysis?.query?.geography) failures.push('query scope is missing')
  if ((analysis?.counts?.core90d ?? -1) !== (evidence.core90d ?? -2)) failures.push('90-day deal count does not match evidence')
  if (analysis?.classification?.direction !== classifyAnalysis(evidence, analysis.rules).direction) failures.push('classification cannot be reproduced from evidence and rules')
  const sections = analysis?.context?.primer ?? []
  const seenClaims = new Set()
  const sourceIds = new Set((analysis?.context?.sources ?? []).map(source => source.id))
  for (const section of sections) for (const claim of section.claims ?? []) {
    const signature = String(claim.text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    if (!signature || seenClaims.has(signature)) failures.push('primer contains an empty or duplicate claim')
    seenClaims.add(signature)
    if (!claim.sourceIds?.length || claim.sourceIds.some(id => !sourceIds.has(id))) failures.push('primer claim is missing a valid citation')
  }
  for (const source of analysis?.context?.sources ?? []) if (!source.source || !source.date || !source.url) failures.push('context source is missing publisher, date, or URL')
  for (const item of analysis?.context?.items ?? []) {
    if (!item.source || !item.date || !item.url) failures.push('context item is missing source, date, or URL')
    if (item.tier !== 'Tracked deal') {
      const itemGeography = item.tag === 'Regional deal' ? 'Other' : analysis.query.geography
      if (!relevanceScore(item.title, item.content ?? '', analysis.query.sector, itemGeography, analysis.query.raw_query).accepted) failures.push('unrelated context item reached the render payload')
    }
  }
  if (sections.length > 0 && sections.length < 4) failures.push('primer contains fewer than four sourced sections')
  return { valid: failures.length === 0, failures }
}

export const analysisTaxonomy = { sectors: SECTORS, geographies: GEOGRAPHIES }
