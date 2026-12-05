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
  const meta = [value.source_name, value.publication_date].filter(Boolean).join(', ')
  const citation = value.source_url ? sourceNumber.get(value.source_url) : undefined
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
2. Use supplied sources for market structure, named participants, market size, growth and valuation first. Cite them as [S#]; cite tracked deals as [D#]. Each citation number must refer to the correspondingly numbered item above.
3. Where supplied sources do not cover the market, use well-established general sector knowledge to make the briefing informative. Clearly mark every model-knowledge estimate, figure, range, or specific unsourced claim with "(est.)". Use approximate ranges, not false precision. Do not fabricate a company name; name only participants you are confident operate in this market and mark unsourced participant claims "(est.)".
4. Use the nearest disclosed proxy when no local benchmark exists. State whether it is a regional, global, or parent-category proxy, and label model-estimated proxy values "(est.)".
5. A lack of tracked deals is a limit of Premia's observed sample, not proof of no market activity.

OUTPUT FORMAT
Return exactly five short paragraphs, each beginning with the bold label shown, followed by one final Basis line. Do not add a preamble, bullets, or other headings.

**Market snapshot.** Describe what this specific sector is in this geography, its structure, demand drivers, distribution, and disclosure limits. Include supplied market size and CAGR with [S#] when available; otherwise give a clearly approximate (est.) range when you can support one from general knowledge.

**Who is active.** Identify notable local participants by role—incumbents, challengers, foreign entrants, buyers or investors. Cite sourced names [S#]. Mark unsourced, well-known participant claims (est.); do not list names you cannot verify from knowledge.

**Valuation and economics.** Explain revenue models and valuation drivers. Give sourced multiples [S#], or an approximate, clearly scoped (est.) range using the nearest relevant proxy. Say when the proxy is not local.

**What the deal tape says.** State the exact 90-day and 12-month tracked deal counts in plain language, and state that the 90-day directional threshold is ${directionalThreshold} deals. ${thin ? 'Say the sample is too small to establish a trend. Do not claim acceleration, deceleration, consensus, a stage, or consolidation.' : 'Describe only a pattern directly supported by the tracked counts.'} Do not include deal dates, headline figures or other numbers in this paragraph; those could be mistaken for Analysis counts.

**So what.** Give a direct, practical read on what a deal professional should investigate next, framed as a working view where it depends on (est.) knowledge. Do not present unsupported deal-flow claims as fact.

Basis: ${p.count365d} tracked deals in the 12-month window plus supplied sources and general sector knowledge; model-knowledge estimates are marked (est.).`
}

export function buildFallbackBriefing(p: SynthesisPromptInput): string {
  const market = p.marketContext
  const primer = [p.sectorOverview, ...(p.sectorPrimer ?? []).map(toText)].filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).slice(0, 3)
  const sourceNumber = new Map(p.backgroundSources.slice(0, 24).map((source, index) => [source.url, index + 1]))
  const cite = (url?: string | null) => url && sourceNumber.has(url) ? ` [S${sourceNumber.get(url)}]` : ''
  const benchmark = [
    market?.market_size?.value != null ? `Sourced market size: ${field(market.market_size, sourceNumber)}.` : '',
    market?.cagr?.value != null ? `Sourced CAGR: ${field(market.cagr, sourceNumber)}.` : '',
  ].filter(Boolean).join(' ')
  const sourced = p.backgroundSources.slice(0, 3).map(source => `${source.content || source.title}${cite(source.url)}`).filter(Boolean)
  const tape = `${p.count90d} deals in the last 90 days and ${p.count365d} in the last 12 months were tracked for this query. The 90-day directional threshold is ${p.analysisRules?.MIN_CORE_DEALS_FOR_DIRECTIONAL ?? 2} deals.${p.count90d < THIN_DEAL_SAMPLE ? ' The sample is too small to establish a trend.' : ''}`
  return [
    `**Market snapshot.** ${[...primer, ...sourced, benchmark].filter(Boolean).join(' ').slice(0, 900) || 'No reliable sector-specific overview is available in the supplied evidence.'}`,
    `**Who is active.** ${sourced.length ? `Supplied research describes these market participants and structures: ${sourced.join(' ').slice(0, 700)}` : `The supplied evidence does not identify local participants in ${p.userInput}; participant names and market shares need confirmation from company filings, local trade sources, and disclosed transactions.`}`,
    `**Valuation and economics.** ${benchmark || 'No sourced local valuation benchmark was supplied. Compare disclosed transactions and public peers with similar revenue models, growth, margins, and market exposure before using a multiple.'}`,
    `**What the deal tape says.** ${tape}`,
    `**So what.** Treat this briefing as a starting hypothesis. Verify local operators, disclosed transactions, and comparable-company economics before drawing a market-wide conclusion.`,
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
