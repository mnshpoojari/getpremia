import { getSectorOverview } from './sectorOverview.js'

const countValue = (value, fallback = 0) => Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : fallback

const scopeDescriptions = {
  'core-90d': 'the 90-day window',
  'core-180d': 'the 180-day window',
  'core-12m': 'the 12-month window',
  'widened-sector-12m': 'widened sector deals in the 12-month window',
  'regional-deals-12m': 'regional deals in the 12-month window',
  'regional-12m': 'regional evidence in the 12-month window',
  'adjacent-12m': 'adjacent sector evidence in the 12-month window',
  'core-90d-subthreshold': 'the 90-day window, below the directional threshold',
  insufficient: 'the available tracked windows',
}

function plainScope(value) {
  const scope = String(value ?? '').trim()
  return scopeDescriptions[scope] ?? 'the relevant tracked window'
}

export function buildDeterministicSectorAnalysis(params, { providerUnavailable = false, entries } = {}) {
  const classification = params.analysisContext?.classification ?? {}
  const counts = params.analysisContext?.counts ?? {}
  const rules = params.analysisContext?.rules ?? {}
  const core90d = countValue(counts.core90d, countValue(params.count90d))
  const core12m = countValue(counts.core12m, countValue(params.count365d, core90d))
  const threshold = countValue(rules.MIN_CORE_DEALS_FOR_DIRECTIONAL, 2)
  const sector = String(params.sector || 'the requested sector').trim()
  const focus = String(params.searchTopic || sector).trim()
  const geography = String(params.geography || 'the requested geography').trim()
  const scope = plainScope(classification.scope)
  const direction = String(classification.direction || 'Insufficient Data').trim()
  const thin = direction === 'Early signal (limited data)' || direction === 'Insufficient Data' || core90d < threshold

  const sources = []
  const fresh = date => {
    const parsed = Date.parse(date ?? '')
    const age = Date.now() - parsed
    return Number.isFinite(parsed) && age >= 0 && age <= 365 * 24 * 60 * 60 * 1000
  }
  const benchmarkEntry = entries?.find(entry => entry.type === 'benchmark' && entry.date && fresh(entry.date))
  const benchmark = entries === undefined && !benchmarkEntry ? (params.backgroundSources ?? []).find(source =>
    /benchmark|market size|cagr/i.test(String(source.title ?? '')) &&
    String(source.content ?? '').trim() && String(source.source ?? '').trim() &&
    String(source.url ?? '').trim() && fresh(source.date),
  ) : null
  const benchmarkText = benchmark
    ? (() => {
        sources.push({ n: 1, id: 'B1', type: 'benchmark', source: benchmark.source, url: benchmark.url, date: benchmark.date, text: `${benchmark.title}: ${benchmark.content}` })
        return ` According to ${benchmark.source}, ${benchmark.title} reports ${String(benchmark.content).replace(/\s+/g, ' ').trim().slice(0, 500)} [1].`
      })()
    : benchmarkEntry
      ? ` According to ${benchmarkEntry.source ?? 'the cited source'}, ${benchmarkEntry.text} [${benchmarkEntry.id}].`
      : ''

  const overview = String(params.sectorOverview ?? getSectorOverview(focus) ?? getSectorOverview(sector) ?? 'No reliable sector-specific overview is available in the supplied evidence.').trim()
  const sectorSection = `**${focus} · ${geography}**\n\n${overview}${benchmarkText}`
  const dealWord90 = core90d === 1 ? 'deal' : 'deals'
  const dealWord12m = core12m === 1 ? 'deal' : 'deals'
  const countsSentence = `Tracked sources show ${core90d} ${dealWord90} in the last 90 days and ${core12m} ${dealWord12m} in the last 12 months for ${focus} in ${geography}; classification is based on ${scope}.`
  const trackedItems = (Array.isArray(params.synthesisItems) ? params.synthesisItems : [])
    .filter(item => item && typeof item.title === 'string' && item.title.trim())
    .map((item, index) => ({ item, index, timestamp: Date.parse(item.published_date ?? '') }))
    .sort((a, b) => {
      const aHasDate = Number.isFinite(a.timestamp)
      const bHasDate = Number.isFinite(b.timestamp)
      if (aHasDate && bHasDate && a.timestamp !== b.timestamp) return b.timestamp - a.timestamp
      if (aHasDate !== bHasDate) return aHasDate ? -1 : 1
      return a.index - b.index
    })
    .slice(0, 5)
    .map(({ item }) => {
      const fields = [item.title.trim()]
      if (typeof item.source === 'string' && item.source.trim()) fields.push(item.source.trim())
      if (typeof item.published_date === 'string' && item.published_date.trim()) fields.push(item.published_date.trim())
      return `- ${fields.join(' — ')}`
    })
  const dataSection = `${countsSentence}${trackedItems.length ? `\n\n${trackedItems.join('\n')}` : ''}\n\n${thin
    ? 'The sample is too small to establish a trend. More independently sourced deals in the next 90-day window would strengthen or change the assessment.'
    : `The 90-day count meets the directional threshold of ${threshold} deals and supports a ${direction} assessment within this scope. More independently sourced deals could confirm or change the assessment.`}`
  const note = providerUnavailable ? '\n\nGenerated without AI synthesis (provider unavailable).' : ''
  return {
    thesis: `## The sector\n\n${sectorSection}\n\n## What the data says\n\n${dataSection}${note}`,
    thesis_sources: sources,
  }
}

export function repairRequiredThesisSections(text, fallbackText, counts = {}) {
  const parse = value => new Map(Array.from(String(value ?? '').matchAll(/^##\s+(.+?)\s*\n([\s\S]*?)(?=^##\s+|$)/gm), match => [match[1].trim().toLowerCase(), match[2].trim()]))
  const current = parse(text)
  const fallback = parse(fallbackText)
  const countMatches = (body, count, window) => {
    const pattern = window === '90d'
      ? /(\d+)\s+(?:tracked\s+)?deals?\s+in\s+the\s+last\s+90\s+days\b/i
      : /(\d+)\s+(?:tracked\s+)?deals?\s+in\s+the\s+last\s+12\s+months\b/i
    const match = body.match(pattern)
    return Boolean(match && Number(match[1]) === count)
  }
  const aliases = {
    'market snapshot': 'market snapshot',
    'who is active': 'who is active',
    'valuation and economics': 'valuation and economics',
    'what the deal tape says': 'what the deal tape says',
    'so what': 'so what',
    'the sector': 'market snapshot',
    'what the data says': 'what the deal tape says',
  }
  const canonical = map => new Map(Array.from(map, ([heading, body]) => [aliases[heading] ?? heading, body]))
  const currentSections = canonical(current)
  const fallbackSections = canonical(fallback)
  const sections = ['market snapshot', 'who is active', 'valuation and economics', 'what the deal tape says', 'so what']
  const labels = { 'market snapshot': 'Market snapshot', 'who is active': 'Who is active', 'valuation and economics': 'Valuation and economics', 'what the deal tape says': 'What the deal tape says', 'so what': 'So what' }
  const bodies = sections.map(heading => {
    let body = currentSections.get(heading) ?? ''
    if (heading === 'what the deal tape says' && (!countMatches(body, counts.core90d, '90d') || !countMatches(body, counts.core12m, '12m'))) body = ''
    if (body.replace(/\[\d+\]/g, '').trim().split(/\s+/).filter(Boolean).length < 4) body = fallbackSections.get(heading) ?? ''
    return `## ${labels[heading]}\n\n${body}`
  })
  return bodies.join('\n\n').trim()
}
