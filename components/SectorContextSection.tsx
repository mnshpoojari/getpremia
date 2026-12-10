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
  if (value == null || !Number.isFinite(value) || value <= 0) return 'Not loaded'
  return `${value >= 1000 ? `${(value / 1000).toFixed(1)}T` : value.toFixed(1)}${suffix}`
}

export default function SectorContextSection({ sector, geography, context, market }: Props) {
  const primer = context?.primer ?? []
  const blocks = [
    ['Market shape', primer.find(section => /market|shape|size|growth/i.test(section.title))],
    ['Who is active', primer.find(section => /active|player|participant/i.test(section.title))],
    ['Competitive landscape', primer.find(section => /competitive|competition|landscape/i.test(section.title))],
  ] as const
  const sourceFor = (ids: number[]) => context?.sources?.find(source => ids.includes(source.id))
  const metrics = [
    { label: 'Market size', field: market?.market_size, value: metricValue(market?.market_size?.value, 'bn'), scope: market?.market_size?.geography_scope ? `${market.market_size.geography_scope} · ${market.market_size.year ?? 'year not stated'}` : 'Scope not loaded' },
    { label: 'Projected CAGR', field: market?.cagr, value: metricValue(market?.cagr?.value, '%'), scope: market?.cagr?.geography_scope ? `${market.cagr.geography_scope} · ${market.cagr.period ?? 'period not stated'}` : 'Scope not loaded' },
    { label: 'EV / EBITDA', field: market?.ev_ebitda, value: metricValue(market?.ev_ebitda?.value, 'x'), scope: market?.ev_ebitda?.geography_scope ?? 'Scope not loaded' },
    { label: 'EV / Revenue', field: market?.ev_revenue, value: metricValue(market?.ev_revenue?.value, 'x'), scope: market?.ev_revenue?.geography_scope ?? 'Scope not loaded' },
  ]
  return <section className="sector-context-section" aria-labelledby="sector-context-title">
    <div className="sector-context-heading">
      <div><div className="mono">SECTOR CONTEXT</div><h2 id="sector-context-title">What the market looks like</h2><p>Context is sourced independently of deal volume for {sector} in {geography}.</p></div>
      <div className="sector-context-legend" aria-label="Confidence legend">{(['sourced', 'indicative', 'model'] as Confidence[]).map(value => <span key={value}><ConfidencePill value={value} /></span>)}</div>
    </div>
    <div className="sector-context-primer-grid">
      {blocks.map(([title, section]) => {
        const claim = section?.claims?.[0]
        const source = claim ? sourceFor(claim.sourceIds) : null
        const confidence: Confidence = claim && source?.date ? 'sourced' : claim ? 'indicative' : 'model'
        return <article className="sector-context-primer-card" key={title}>
          <div className="sector-context-card-top"><h3>{title}</h3><ConfidencePill value={confidence} /></div>
          <p>{claim?.text ?? 'Not loaded. No sector-matched context qualified for this block.'}</p>
          <div className="sector-context-source">{source ? `${source.source} · ${sourceDate(source.date)}` : 'Premia estimate · no source'}</div>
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
