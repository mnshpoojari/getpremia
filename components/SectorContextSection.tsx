'use client'

import type { MarketContextResult } from '@/lib/queries/marketContext'
import type { SectorContext } from '@/lib/queries/sectorContext'

type Props = { sector: string; geography: string; context?: SectorContext | null; market?: MarketContextResult | null }
type Confidence = 'sourced' | 'indicative' | 'model'

const confidenceMeta: Record<Confidence, { label: string; className: string }> = {
  sourced: { label: 'SOURCED', className: 'sector-context-confidence--sourced' },
  indicative: { label: 'INDICATIVE', className: 'sector-context-confidence--indicative' },
  model: { label: 'MODEL ESTIMATE', className: 'sector-context-confidence--model' },
}

function ConfidencePill({ value }: { value: Confidence }) {
  const meta = confidenceMeta[value]
  return <span className={`sector-context-confidence ${meta.className}`}>{meta.label}</span>
}

function sourceDate(date?: string | null) { return date || 'date not stated' }

function fieldConfidence(field: { value?: number | null; source_url?: string | null; publication_date?: string | null; geography_scope?: string | null } | null | undefined, geography: string): Confidence {
  if (!field?.value || !field.source_url) return 'model'
  if (field.publication_date && (field.geography_scope === geography || field.geography_scope === 'Global')) return 'sourced'
  return 'indicative'
}

function metricValue(value: number | null | undefined, suffix = '') {
  if (value == null || !Number.isFinite(value) || value <= 0) return 'Unavailable'
  return `${value >= 1000 ? `${(value / 1000).toFixed(1)}T` : value.toFixed(1)}${suffix}`
}

export default function SectorContextSection({ sector, geography, context, market }: Props) {
  const primer = context?.primer ?? []
  const sourceFor = (ids: number[]) => context?.sources?.find(source => ids.includes(source.id))
  const sectionFor = (keys: string[], titlePattern: RegExp) => primer.find(section => keys.includes(section.key)) ?? primer.find(section => titlePattern.test(section.title))
  const sourceText = (source: { title?: string; content?: string }) => `${source.title ?? ''} ${source.content ?? ''}`
  const fallbackSource = (pattern: RegExp) => context?.sources?.find(source => pattern.test(sourceText(source)))
  const firstSentence = (text: string) => text.replace(/\s+/g, ' ').trim().match(/^.{40,260}?[.!?](?:\s|$)/)?.[0]?.trim() ?? text.replace(/\s+/g, ' ').trim().slice(0, 260)
  const blocks = [
    {
      title: 'Market shape',
      section: sectionFor(['size_and_growth', 'what_it_is'], /market|shape|size|growth|overview/i),
      fallback: fallbackSource(/market size|market value|CAGR|growth forecast/i),
      unavailable: `No dated market-size or growth source was qualified for ${sector} in ${geography}.`,
    },
    {
      title: 'Who is active',
      section: sectionFor(['structure', 'activity'], /active|player|participant|company|brand/i),
      fallback: fallbackSource(/key players?|leading companies|major players?|participants?|brands?/i),
      unavailable: `No dated participant or company source was qualified for ${sector} in ${geography}.`,
    },
    {
      title: 'Competitive landscape',
      section: sectionFor(['structure', 'drivers', 'risks'], /competitive|competition|landscape|market share/i),
      fallback: fallbackSource(/competitive landscape|market share|dominant players?|fragmented|consolidated/i),
      unavailable: `No dated competitive-landscape source was qualified for ${sector} in ${geography}.`,
    },
  ] as const
  const metrics = [
    { label: 'Market size', field: market?.market_size, value: metricValue(market?.market_size?.value, 'bn'), scope: market?.market_size?.geography_scope ? `${market.market_size.geography_scope} · ${market.market_size.year ?? 'year not stated'}` : 'No qualified scope' },
    { label: 'Projected CAGR', field: market?.cagr, value: metricValue(market?.cagr?.value, '%'), scope: market?.cagr?.geography_scope ? `${market.cagr.geography_scope} · ${market.cagr.period ?? 'period not stated'}` : 'No qualified scope' },
    { label: 'EV / EBITDA', field: market?.ev_ebitda, value: metricValue(market?.ev_ebitda?.value, 'x'), scope: market?.ev_ebitda?.geography_scope ?? 'No qualified scope' },
    { label: 'EV / Revenue', field: market?.ev_revenue, value: metricValue(market?.ev_revenue?.value, 'x'), scope: market?.ev_revenue?.geography_scope ?? 'No qualified scope' },
  ]
  return <section className="sector-context-section" aria-labelledby="sector-context-title">
    <div className="sector-context-heading">
      <div><div className="mono">SECTOR CONTEXT</div><h2 id="sector-context-title">What the market looks like</h2><p>Context is sourced independently of deal volume for {sector} in {geography}.</p></div>
      <div className="sector-context-legend" aria-label="Confidence legend">{(['sourced', 'indicative', 'model'] as Confidence[]).map(value => <span key={value}><ConfidencePill value={value} /></span>)}</div>
    </div>
    <div className="sector-context-primer-grid">
      {blocks.map(({ title, section, fallback, unavailable }) => {
        const claim = section?.claims?.[0]
        const source = claim ? sourceFor(claim.sourceIds) : fallback
        const fallbackText = fallback?.content ? firstSentence(fallback.content) : null
        const confidence: Confidence = source?.date ? 'sourced' : claim || fallbackText ? 'indicative' : 'model'
        return <article className="sector-context-primer-card" key={title}>
          <div className="sector-context-card-top"><h3>{title}</h3><ConfidencePill value={confidence} /></div>
          <p>{claim?.text ?? fallbackText ?? unavailable}</p>
          <div className="sector-context-source">{source ? <>{source.url ? <a href={source.url} target="_blank" rel="noopener noreferrer">{source.source}</a> : source.source} · {sourceDate(source.date)}</> : 'Premia baseline · no qualified source'}</div>
        </article>
      })}
    </div>
    <div className="sector-context-metrics">
      {metrics.map(metric => { const confidence = fieldConfidence(metric.field, geography); const source = metric.field?.source_title || metric.field?.source_name; return <article className={`sector-context-metric sector-context-metric--${confidence}`} key={metric.label}>
        <div className="sector-context-card-top"><div className="mono">{metric.label}</div><ConfidencePill value={confidence} /></div>
        <strong>{metric.value}</strong><span>{metric.scope}</span><div className="sector-context-source">{source ? `${source} · ${sourceDate(metric.field?.publication_date)}` : 'Premia estimate · no source'}</div>
      </article> })}
    </div>
    <div className="sector-context-basis">Basis: valuation uses the strongest sector-matched source available; global or undated figures remain labelled indicative.</div>
  </section>
}
