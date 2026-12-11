export function canDisplayMarketSize(field, queryGeography) {
  const value = Number(field?.value)
  const canonicalGeography = value => {
    const normalized = String(value ?? '').trim().toLowerCase().replace(/[.,]/g, '')
    if (['us', 'usa', 'united states', 'united states of america'].includes(normalized)) return 'united states'
    if (['uk', 'united kingdom', 'great britain'].includes(normalized)) return 'united kingdom'
    return normalized
  }
  const expected = canonicalGeography(queryGeography)
  const stated = canonicalGeography(field?.geography_scope)
  return Number.isFinite(value) && value > 0 &&
    Boolean(field?.source_title) && Boolean(field?.source_url) && Boolean(expected) && Boolean(stated)
}

export function marketSizeScopeNote(field) {
  const segment = String(field?.segment_scope ?? '').trim()
  return segment ? segment : 'Segment scope not verified'
}

export function selectVisibleBenchmarkCards(cards) {
  return cards.filter(card => Number.parseFloat(String(card.value ?? '').replace(/^\$/, '')) > 0 &&
    Boolean(card.sourceTitle) && Boolean(card.sourceUrl) && Boolean(String(card.scopeLabel ?? '').trim()))
}

export function benchmarkDisplayNote(visibleCount, totalCount = 4) {
  return visibleCount > 0 && visibleCount < totalCount
    ? 'Metrics shown only where a dated, scoped source was found.'
    : null
}

export function marketYearLabel(year) { return year == null ? 'year not stated' : `market year ${year}` }
export function inferredGeographyLabel(field) { return field?.geography_basis === 'inferred_source_title' ? 'geography inferred from source title' : field?.geography_scope }
export function sourceTitleOrDomain(title, url) {
  if (title) return title
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return null }
}
export function canDisplayMultiple(field, title, requestedGeography) {
  const value = Number(field?.value)
  const scope = String(field?.geography_scope ?? '').trim()
  const segment = String(field?.segment_scope ?? '').trim()
  const knownSegment = segment && !/^segment scope not stated by source$/i.test(segment)
  const knownGeo = scope && !/^geography not verified$/i.test(scope) && (!requestedGeography || scope === requestedGeography || scope === 'Global' || /^(North America|South America|Europe|Asia(?:-Pacific)?|Middle East|Latin America|Africa)$/i.test(scope))
  return Number.isFinite(value) && value > 0 && Boolean(title) && Boolean(field?.source_url) && Boolean(knownSegment) && Boolean(knownGeo)
}
export function conflictingCandidateNote(candidates, metricType) {
  const accepted = (candidates ?? []).filter(c => c.metric_type === metricType && c.accepted && c.value > 0)
  if (accepted.length < 2) return null
  const values = accepted.map(c => c.value)
  const min = Math.min(...values), max = Math.max(...values)
  if (max / min <= 3) return null
  const preferred = accepted.find(c => c.stated_year != null && c.stated_geography && c.stated_geography !== 'Global')
  if (!preferred) return null
  return `Sources disagree; other estimates range from ${min} to ${max}.`
}
