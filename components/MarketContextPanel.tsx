'use client'

import type { MarketContextResult } from '@/lib/queries/marketContext'
import { canDisplayMarketSize, marketSizeScopeNote } from '@/lib/queries/marketContextDisplay'

interface Props {
  data: MarketContextResult
  isMobile: boolean
  prominent?: boolean
  fallbackGeography?: string
}

function SourceLink({ name, title, url, publicationDate }: { name: string | null; title?: string | null; url: string | null; publicationDate?: string | null }) {
  if (!name && !title) return null
  if (!url) return <span style={{ fontSize: 10, color: 'var(--ink-mute)', fontFamily: 'var(--font-mono, monospace)', letterSpacing: '.04em' }}>{title || name}{publicationDate ? ` · published ${publicationDate}` : ''}</span>
  return (
    <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'baseline' }}>
      <a href={url} target="_blank" rel="noopener noreferrer" className="results-source-link" style={{ fontSize: 11, fontFamily: 'var(--font-mono, monospace)', letterSpacing: '.04em' }}>{title || name} ↗</a>
      {publicationDate && <span style={{ fontSize: 10, color: 'var(--ink-mute)' }}>Published {publicationDate}</span>}
    </span>
  )
}

function MetricCell({
  label,
  value,
  sub,
  sourceName,
  sourceTitle,
  sourceUrl,
  publicationDate,
  missingReason,
}: {
  label: string
  value: string | null
  sub?: string | null
  sourceName: string | null
  sourceTitle?: string | null
  sourceUrl: string | null
  publicationDate?: string | null
  missingReason?: string
}) {
  return (
    <div className="results-market-cell">
      <div style={{ fontSize: 10, letterSpacing: '.14em', color: 'var(--ink-mute)', fontFamily: 'var(--font-mono, monospace)', marginBottom: 6 }}>{label}</div>
      {value != null ? (
        <>
          <div style={{ fontSize: 26, lineHeight: 1.05, color: 'var(--ink)', fontVariantNumeric: 'tabular-nums', marginBottom: 2 }}>{value}</div>
          {sub && <div style={{ fontSize: 11, color: 'var(--ink-mute)', marginBottom: 6 }}>{sub}</div>}
          <SourceLink name={sourceName} title={sourceTitle} url={sourceUrl} publicationDate={publicationDate} />
        </>
      ) : (
        <div title={missingReason ?? 'No sourced benchmark is available for this metric.'} style={{ fontSize: 12, color: 'var(--ink-mute)', lineHeight: 1.4 }}>Not sourced</div>
      )}
    </div>
  )
}

export default function MarketContextPanel({ data, isMobile, prominent = false, fallbackGeography }: Props) {
  const hasValidMultiple = (value: number | null) => value != null && Number.isFinite(value) && value > 0
  const cagrValue = data.cagr.value != null && data.cagr.publication_date && data.cagr.scope_match !== 'unverified'
    ? `${data.cagr.value.toFixed(1)}%`
    : null

  const geographyLabel = (scope?: string | null) => scope ?? (fallbackGeography && !['Other', 'Global (no geography specified)'].includes(fallbackGeography) ? `${fallbackGeography} · scope unverified` : 'Scope unverified')
  const scopeLabel = (field: { scope_match?: string | null; segment_scope?: string | null }) => field.scope_match === 'narrower'
    ? `${field.segment_scope ?? 'Narrower segment'} only; not the whole market`
    : field.scope_match === 'exact' ? (field.segment_scope ?? 'Requested segment') : (field.segment_scope ?? 'Segment scope unverified')
  const cagrSub = data.cagr.value != null ? `${scopeLabel(data.cagr)} · ${data.cagr.period ?? 'period not stated'} · ${geographyLabel(data.cagr.geography_scope)} · published ${data.cagr.publication_date ?? 'date not sourced'}` : null

  const isMarketSizeProjection = data.market_size.year != null && data.market_size.year > new Date().getFullYear()
  const sizeValue = canDisplayMarketSize(data.market_size, fallbackGeography)
    ? `$${data.market_size.value! >= 1000
        ? `${(data.market_size.value! / 1000).toFixed(1)}T`
        : `${data.market_size.value!.toFixed(1)}bn`}`
    : null

  const sizeSub = sizeValue != null ? `${marketSizeScopeNote(data.market_size)} · market year ${data.market_size.year} · ${geographyLabel(data.market_size.geography_scope)} · published ${data.market_size.publication_date}` : null

  const evRevValue = hasValidMultiple(data.ev_revenue.value) && data.ev_revenue.publication_date && data.ev_revenue.scope_match !== 'unverified' ? `${data.ev_revenue.value!.toFixed(1)}x` : null
  const evEbitdaValue = hasValidMultiple(data.ev_ebitda.value) && data.ev_ebitda.publication_date && data.ev_ebitda.scope_match !== 'unverified' ? `${data.ev_ebitda.value!.toFixed(1)}x` : null
  const multipleSub = (field: typeof data.ev_revenue) => [field.context, scopeLabel(field), geographyLabel(field.geography_scope), `published ${field.publication_date ?? 'date not sourced'}`].filter(Boolean).join(' · ')

  const metrics = [
    { label: isMarketSizeProjection ? 'PROJECTED MARKET SIZE' : 'MARKET SIZE', value: sizeValue, sub: sizeSub, sourceName: data.market_size.source_name, sourceTitle: data.market_size.source_title, sourceUrl: data.market_size.source_url, publicationDate: data.market_size.publication_date, missingReason: 'Not sourced: a market size matching the requested geography and a stated market year was not found.' },
    { label: 'PROJECTED CAGR', value: cagrValue, sub: cagrSub, sourceName: data.cagr.source_name, sourceUrl: data.cagr.source_url, publicationDate: data.cagr.publication_date, missingReason: data.cagr.scope_match === 'narrower' ? `Not sourced for the whole market; the source covers ${data.cagr.segment_scope ?? 'a narrower segment'} only.` : 'Not sourced: a dated CAGR with a matching segment scope was not found.' },
    { label: 'EV / REVENUE', value: evRevValue, sub: multipleSub(data.ev_revenue), sourceName: data.ev_revenue.source_name, sourceUrl: data.ev_revenue.source_url, publicationDate: data.ev_revenue.publication_date, missingReason: 'Not sourced: no dated EV/Revenue multiple with matching segment scope.' },
    { label: 'EV / EBITDA', value: evEbitdaValue, sub: multipleSub(data.ev_ebitda), sourceName: data.ev_ebitda.source_name, sourceUrl: data.ev_ebitda.source_url, publicationDate: data.ev_ebitda.publication_date, missingReason: 'Not sourced: no dated EV/EBITDA multiple with matching segment scope.' },
  ]
  const displayMetrics = prominent
    ? (['PROJECTED MARKET SIZE', 'PROJECTED CAGR', 'EV / REVENUE', 'EV / EBITDA'] as const).map(label => metrics.find(metric => metric.label === label)
      ?? (label === 'PROJECTED MARKET SIZE' ? metrics.find(metric => metric.label === 'MARKET SIZE') : undefined)
      ?? {
        label, value: null, sub: null, sourceName: null, sourceTitle: null, sourceUrl: null, publicationDate: null, missingReason: undefined,
      })
    : metrics

  return (
    <section className={`paper results-market-context${prominent ? ' results-market-context--prominent' : ''}`} style={{ padding: 0, overflow: 'hidden' }}>
      <div style={{ padding: isMobile ? '14px 16px 10px' : '16px 20px 10px', borderBottom: '1px solid var(--results-line)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <div className="mono" style={{ fontSize: 10, letterSpacing: '.18em', color: 'var(--ink-mute)', marginBottom: 2 }}>MARKET CONTEXT</div>
          <div className="serif" style={{ fontSize: 17, color: 'var(--ink)', fontWeight: 400 }}>Sector benchmarks</div>
          <div style={{ fontSize: 12, color: 'var(--ink-mute)', marginTop: 4 }}>Geography scope is shown with each metric; global figures are labeled Global.</div>
        </div>
        <a
          href="/methodology"
          className="results-method-link"
          style={{ fontSize: 11, fontFamily: 'var(--font-mono, monospace)' }}
        >
          How we source this ↗
        </a>
      </div>

      <div className="results-market-grid" style={{ borderBottom: data.key_insight && data.key_insight_source?.url ? '1px solid var(--results-line)' : 'none' }}>
          {displayMetrics.map(m => (
            <MetricCell
              key={m.label}
              label={m.label}
              value={m.value}
              sub={m.sub}
              sourceName={m.sourceName}
              sourceTitle={m.sourceTitle}
              sourceUrl={m.sourceUrl}
              publicationDate={m.publicationDate}
              missingReason={m.missingReason}
            />
          ))}
      </div>

      {data.key_insight && data.key_insight_source?.url && (
        <div style={{ padding: isMobile ? '14px 16px' : '16px 20px', background: 'var(--results-soft-gold)' }}>
          <div className="mono" style={{ fontSize: 10, letterSpacing: '.14em', color: 'var(--results-gold)', marginBottom: 5 }}>RESEARCH CONTEXT</div>
          <p style={{ margin: 0, color: 'var(--results-ink)', fontSize: 13, lineHeight: 1.6 }}>{data.key_insight}</p>
          <a href={data.key_insight_source.url} target="_blank" rel="noopener noreferrer" className="results-source-link" style={{ display: 'inline-block', marginTop: 7, fontSize: 10 }}>{data.key_insight_source.source} ↗</a>
        </div>
      )}
    </section>
  )
}
