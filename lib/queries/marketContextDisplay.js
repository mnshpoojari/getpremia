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
    Boolean(field?.publication_date) && Boolean(field?.source_title) && Boolean(field?.source_url) &&
    Boolean(expected) && stated === expected
}

export function marketSizeScopeNote(field) {
  const segment = String(field?.segment_scope ?? '').trim()
  return `Segment scope not verified${segment ? ` (source describes ${segment})` : ''}`
}
