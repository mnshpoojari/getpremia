export function canDisplayMarketSize(field, queryGeography) {
  const value = Number(field?.value)
  const year = Number(field?.year)
  const canonicalGeography = value => {
    const normalized = String(value ?? '').trim().toLowerCase().replace(/[.,]/g, '')
    if (['us', 'usa', 'united states', 'united states of america'].includes(normalized)) return 'united states'
    if (['uk', 'united kingdom', 'great britain'].includes(normalized)) return 'united kingdom'
    return normalized
  }
  const expected = canonicalGeography(queryGeography)
  const stated = canonicalGeography(field?.geography_scope)
  return Number.isFinite(value) && value > 0 && Number.isInteger(year) && year >= 1990 &&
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
