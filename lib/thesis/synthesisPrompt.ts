export const THIN_DEAL_SAMPLE = 5

export const BRIEFING_LABELS = [
  'Market snapshot',
  'Who is active',
  'Valuation and economics',
  'What the deal tape says',
  'So what',
] as const

type Deal = { title: string; url?: string; published_date?: string; source?: string }
type BackgroundSource = { title: string; content?: string; source: string; url: string; date: string }
type MarketField = {
  value?: string | number | null
  source_name?: string | null
  publication_date?: string | null
  source_url?: string | null
  geography_scope?: string | null
  segment_scope?: string | null
  scope_match?: 'exact' | 'narrower' | 'unverified' | null
  year?: number | null
  period?: string | null
  context?: string | null
} | null | undefined
type MarketContext = {
  market_size?: MarketField
  cagr?: MarketField
  ev_revenue?: MarketField
  ev_ebitda?: MarketField
  key_insight?: string | null
} | null | undefined

export interface SynthesisPromptInput {
  userInput: string
  sector: string
  geography: string
  rawQuery?: string
  subSector?: string
  consensusState: string
  analysisClassification?: string
  count30d: number
  count90d: number
  count365d: number
  mediaCount90d: number
  signalTier: string
  synthesisItems: Deal[]
  backgroundSources: BackgroundSource[]
  sectorPrimer?: unknown[]
  sectorOverview?: string
  marketContext?: MarketContext
  analysisCounts?: Record<string, number>
  analysisRules?: Record<string, number>
}

const toText = (x: unknown): string => typeof x === 'string'
  ? x
  : x && typeof x === 'object'
    ? Object.values(x as Record<string, unknown>).filter((v): v is string => typeof v === 'string').join(' — ')
    : ''

function field(value: MarketField, sourceNumber: Map<string, number>): string {
  if (!value || value.value == null || value.value === '') return 'not found in supplied market sources'
  const citation = value.source_url ? sourceNumber.get(value.source_url) : undefined
  if (!citation || !value.publication_date || value.scope_match === 'unverified') return 'not found with verified scope, date, and source in supplied market sources'
  const meta = [value.segment_scope, value.geography_scope, value.year ? `market year ${value.year}` : value.period, value.source_name, `published ${value.publication_date}`, value.scope_match === 'narrower' ? 'narrower segment only' : null].filter(Boolean).join(', ')
  return `${value.value}${meta ? ` (${meta})` : ''}${citation ? ` [S${citation}]` : ''}`
}

export function buildSynthesisPrompt(p: SynthesisPromptInput): string {
  const thin = p.count90d < THIN_DEAL_SAMPLE
  const deals = p.synthesisItems.slice(0, 8).map((deal, index) =>
    `[D${index + 1}] ${deal.published_date ?? 'undated'} | ${deal.title} | ${deal.source ?? 'unknown source'}`,
  ).join('\n') || 'None tracked in scope.'
  const sources = p.backgroundSources.slice(0, 24).map((source, index) =>
    `[S${index + 1}] ${source.title} (${source.source}, ${source.date}): ${(source.content ?? '').slice(0, 450)}`,
  ).join('\n') || 'None supplied.'
  const primer = (p.sectorPrimer ?? []).map(toText).filter(Boolean).slice(0, 8).map(text => `- ${text}`).join('\n') || 'None supplied.'
  const sourceNumber = new Map(p.backgroundSources.slice(0, 24).map((source, index) => [source.url, index + 1]))
  const market = p.marketContext
  const counts = p.analysisCounts ?? { core30d: p.count30d, core90d: p.count90d, core12m: p.count365d }
  const rules = p.analysisRules ?? {}
  const directionalThreshold = rules.MIN_CORE_DEALS_FOR_DIRECTIONAL ?? 2

  return `You are Premia's capital-markets research analyst. Write a useful, candid sector briefing for M&A advisers and fund managers. Be specific and direct without claiming more certainty than the evidence supports.

PURPOSE AND SUBJECT
The user should leave able to speak credibly for about a minute about the subject in its geography. Always write all five sections, including when zero deals were tracked. The user's exact query defines the subject: "${p.userInput}". Geography: ${p.geography}. Internal sector bucket: ${p.sector}. Sub-sector: ${p.subSector || p.rawQuery || 'not separately identified'}. The bucket is a coarse filing label and must not replace or broaden the user's subject.

TRACKED DEAL FACTS (the only source for tracked deal counts and transactions)
Analysis.counts: ${JSON.stringify(counts)}
Analysis.rules: ${JSON.stringify(rules)}
Analysis classification: ${p.analysisClassification ?? p.consensusState}.
Media mentions in the last 90 days: ${p.mediaCount90d}.
${thin ? `The 90-day sample is thin: fewer than ${THIN_DEAL_SAMPLE} tracked deals. Say plainly that it is too small to establish a trend; do not extrapolate.` : 'Describe only activity patterns supported by the tracked counts.'}
Tracked deals:
${deals}

SUPPLIED MARKET EVIDENCE
Market size: ${field(market?.market_size, sourceNumber)}
CAGR: ${field(market?.cagr, sourceNumber)}
EV/Revenue: ${field(market?.ev_revenue, sourceNumber)}
EV/EBITDA: ${field(market?.ev_ebitda, sourceNumber)}
Key insight: ${market?.key_insight ?? 'not supplied'}
Background sources:
${sources}
Sector-primer claims:
${[p.sectorOverview, primer].filter(Boolean).flat().join('\n') || 'None supplied.'}

EVIDENCE AND ESTIMATE RULES
1. Never invent a deal, deal date, buyer, headline, tracked count, or platform classification. These come only from the tracked deal list and Analysis data above. Check that each cited deal concerns the user's exact subject and geography; exclude it if it is off-scope.
2. Use supplied sources for market structure, named participants, market size, growth and valuation first. Cite them as [S#]; cite tracked deals as [D#]. Each citation number must refer to the correspondingly numbered item above. Do not fabricate sources or citations.
3. The briefing must still teach the reader about the sector if deal evidence is sparse. Where supplied sources do not cover a point, use accurate, non-specific general sector knowledge and label the sentence "General context:". It may describe business models, value chains, distribution, common participant archetypes, competitive dynamics and economic drivers. It must not imply a particular company is active, claim current deal activity, or include figures, dates, named organizations or market-share claims. Do not use "(est.)" on qualitative sentences.
4. Use the nearest disclosed proxy when no local benchmark exists. State whether it is a regional, global, or parent-category proxy, and label model-estimated proxy values "(est.)". Never invent a numeric market size, CAGR or valuation multiple; if none is sourced, explain the economics qualitatively and state that a sourced figure is unavailable.
5. A lack of tracked deals is a limit of Premia's observed sample, not proof of no market activity. Keep the sector background useful while clearly separating it from the tracked sample.

OUTPUT FORMAT
Return exactly five labeled sections, each beginning with the bold label shown, followed by one final Basis line. Give the reader a compact but substantive brief: usually 2–5 sentences per section, with more space for the sector structure and deal interpretation when evidence supports it. Do not compress a section into a gap sentence when useful, safe context can be given. Do not add a preamble or other headings.

**Market snapshot.** Write a substantive sector orientation, not a one-line definition: explain the relevant value chain, business models, routes to market, structural demand drivers, competitive structure, and geography-specific operating or disclosure context. Use sourced evidence where available and plainly label uncited generic knowledge "General context:". Give enough detail for a reader to discuss the sector even when no deals were tracked. For every market-size or growth figure state geography, segment, year or forecast period, and cite the source. Do not describe a narrower-segment figure as applying to the whole sector; label the true segment.

**Who is active.** List named participants only when a supplied source supports the named participant and its stated role or activity. Cite each name [S#] and distinguish historical/source-reported activity from current activity; do not imply a source shows a current active mandate unless it says so. When fewer than three named participants are supportable, retain any supported names and add a clearly labeled "General context:" explanation of the typical participant archetypes and how they compete or partner in this value chain. Do not use generic categories as if they were verified current participants. State briefly when current named participants could not be established from the sources.

**Valuation and economics.** Include any EV/Revenue or EV/EBITDA multiple only when a supplied source reports the value, geography, segment, publication date, and citation [S#]. If no such multiple is available, say so plainly, then give a useful "General context:" explanation of the operating metrics that typically drive value in this sector (for example retention, recurring revenue, margins, customer concentration, working capital, or capital intensity, where relevant). Do not invent or imply a numeric multiple.

**What the deal tape says.** State the exact 90-day and 12-month tracked deal counts in plain language, and state that the 90-day directional threshold is ${directionalThreshold} deals. ${thin ? 'Say the sample is too small to establish a trend. Do not claim acceleration, deceleration, consensus, a stage, or consolidation.' : 'Describe only a pattern directly supported by the tracked counts.'} You may name up to two relevant tracked transactions from the deal list with [D#] citations to show what the observed activity involves, but do not claim a deal is dictating or causing a sector-wide shift unless the cited evidence establishes that. Do not include deal dates, headline figures or other numbers in this paragraph; those could be mistaken for Analysis counts.

**So what.** Close with a short, specific implication for a deal professional: what to test, what would change the view, and which evidence gap matters most. When tracked evidence is thin, do not present a sector hypothesis as a deal-tape finding; identify the diligence as general context and state that the sample cannot establish a trend. Otherwise tie conclusions about deal activity to the counts and cited evidence above. Only attach "(est.)" to a numeric estimate derived by the system; never to a qualitative claim.

Basis: ${p.count365d} tracked deals in the 12-month window plus supplied sources and general sector knowledge; model-knowledge estimates are marked (est.).`
}

export function buildFallbackBriefing(p: SynthesisPromptInput): string {
  const market = p.marketContext
  const sourceNumber = new Map(p.backgroundSources.slice(0, 24).map((source, index) => [source.url, index + 1]))
  const cite = (url?: string | null) => url && sourceNumber.has(url) ? ` [S${sourceNumber.get(url)}]` : ''
  const benchmark = [
    market?.market_size?.value != null && market.market_size.publication_date && market.market_size.scope_match !== 'unverified' && market.market_size.source_url && sourceNumber.has(market.market_size.source_url)
      ? `A sourced benchmark reports USD ${market.market_size.value}bn for ${market.market_size.segment_scope ?? 'the stated segment'} in ${market.market_size.geography_scope ?? p.geography}, market year ${market.market_size.year ?? 'not stated'}; published ${market.market_size.publication_date}${cite(market.market_size.source_url)}.` : '',
    market?.cagr?.value != null && market.cagr.publication_date && market.cagr.scope_match !== 'unverified' && market.cagr.source_url && sourceNumber.has(market.cagr.source_url)
      ? `A sourced benchmark reports ${market.cagr.value}% CAGR for ${market.cagr.segment_scope ?? 'the stated segment'} in ${market.cagr.geography_scope ?? p.geography} over ${market.cagr.period ?? 'the stated period'}; published ${market.cagr.publication_date}${cite(market.cagr.source_url)}.` : '',
  ].filter(Boolean)
  const exactMultiple = (field: NonNullable<MarketContext>['ev_revenue'], label: string) =>
    field?.value != null && field.publication_date && field.scope_match !== 'unverified' && field.source_url && sourceNumber.has(field.source_url)
      ? `${label} ${field.value}x for ${field.segment_scope ?? 'the stated segment'} in ${field.geography_scope ?? p.geography}, published ${field.publication_date}${cite(field.source_url)}.` : ''
  const valuation = [exactMultiple(market?.ev_revenue, 'EV/Revenue'), exactMultiple(market?.ev_ebitda, 'EV/EBITDA')].filter(Boolean)
  const deal90 = p.count90d === 1 ? 'deal' : 'deals'
  const deal12m = p.count365d === 1 ? 'deal' : 'deals'
  const tape = `${p.count90d} ${deal90} in the last 90 days and ${p.count365d} ${deal12m} in the last 12 months were tracked for this query. The 90-day directional threshold is ${p.analysisRules?.MIN_CORE_DEALS_FOR_DIRECTIONAL ?? 2} deals.${p.count90d < THIN_DEAL_SAMPLE ? ' The sample is too small to establish a trend.' : ''}`
  const overview = p.sectorOverview?.trim()
    ? `General context: ${p.sectorOverview.trim()}`
    : 'No sourced sector description available for this query.'
  const diligenceChecklist = p.count90d === 0 && p.count365d === 0
    ? 'Assess revenue quality, customer retention, customer concentration, and contract terms before forming a view.'
    : 'Treat the tracked transactions as a starting sample and verify each disclosed price, revenue basis, and buyer rationale before drawing broader conclusions.'
  return [
    `**Market snapshot.** ${[overview, ...benchmark].filter(Boolean).join(' ')}`,
    `**Who is active.** General context: Depending on the value chain, the ecosystem can include scaled operators, specialist vendors, distribution partners, and financial or strategic investors. Current named participants could not be established from the supplied sources.`,
    `**Valuation and economics.** ${valuation.length ? valuation.join(' ') : 'General context: Economics are commonly assessed through revenue quality, growth durability, margins, customer concentration, cash conversion, and capital needs; the relevant drivers depend on the business model. No sourced valuation multiples are available for this sector and geography.'}`,
    `**What the deal tape says.** ${tape}`,
    `**So what.** ${diligenceChecklist}`,
    `Basis: ${p.count365d} tracked deals in the 12-month window plus supplied sources.`,
  ].join('\n\n')
}

export function buildUnavailableBriefing(p: SynthesisPromptInput): string {
  const market = p.marketContext
  const sourceNumber = new Map(p.backgroundSources.slice(0, 24).map((source, index) => [source.url, index + 1]))
  const benchmark = [
    market?.market_size?.value != null ? `Sourced market size: ${field(market.market_size, sourceNumber)}.` : '',
    market?.cagr?.value != null ? `Sourced CAGR: ${field(market.cagr, sourceNumber)}.` : '',
    market?.ev_revenue?.value != null ? `Sourced EV/Revenue: ${field(market.ev_revenue, sourceNumber)}.` : '',
    market?.ev_ebitda?.value != null ? `Sourced EV/EBITDA: ${field(market.ev_ebitda, sourceNumber)}.` : '',
  ].filter(Boolean)
  const sourcedFigures = p.backgroundSources.slice(0, 24).flatMap((source, index) => {
    const content = String(source.content || source.title || '').replace(/\s+/g, ' ').trim()
    const figures = content.split(/(?<=[.!?])\s+/).filter(sentence => /\d/.test(sentence))
    return figures.slice(0, 4).map(sentence => `${sentence} [S${index + 1}]`)
  })
  return ['Briefing unavailable, please retry.', ...benchmark, ...sourcedFigures].join('\n\n')
}
