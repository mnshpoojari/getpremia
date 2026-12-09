'use client'

import type { MarketContextResult } from '@/lib/queries/marketContext'
import { benchmarkDisplayNote, canDisplayMarketSize, marketSizeScopeNote, selectVisibleBenchmarkCards, marketYearLabel, sourceTitleOrDomain } from '@/lib/queries/marketContextDisplay'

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
      <span style={{ fontSize: 10, color: 'var(--ink-mute)' }}>Published {publicationDate ?? 'date not stated'}</span>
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
        <div title={missingReason ?? 'No sourced benchmark is available for this metric.'} style={{ fontSize: 12, color: 'var(--ink-mute)', lineHeight: 1.4 }}>{missingReason ?? 'No qualifying sourced figure found.'}</div>
      )}
    </div>
  )
}

export default function MarketContextPanel({ data, isMobile, prominent = false, fallbackGeography }: Props) {
  const hasValidMultiple = (value: number | null) => value != null && Number.isFinite(value) && value > 0
  const cagrValue = data.cagr.value != null && data.cagr.source_title && data.cagr.source_url && data.cagr.value > 0 && data.cagr.scope_match !== 'unverified'
    ? `${data.cagr.value.toFixed(1)}%`
    : null

  const geographyLabel = (field: { geography_scope?: string | null; geography_basis?: string | null }) => field.geography_basis === 'inferred_source_title' ? 'geography inferred from source title' : field.geography_scope ?? (fallbackGeography ? `${fallbackGeography} · scope unverified` : 'Scope unverified')
  const scopeLabel = (field: { scope_match?: string | null; segment_scope?: string | null }) => field.segment_scope ? `${field.segment_scope}${field.scope_match === 'narrower' ? ' only' : ''}` : 'Segment scope not verified'
  const cagrSub = data.cagr.value != null ? `${scopeLabel(data.cagr)} · ${data.cagr.period ?? 'period not stated'} · ${geographyLabel(data.cagr)} · published ${data.cagr.publication_date ?? 'date not stated'}` : null

  const isMarketSizeProjection = data.market_size.year != null && data.market_size.year > new Date().getFullYear()
  const sizeValue = canDisplayMarketSize(data.market_size, fallbackGeography)
    ? `$${data.market_size.value! >= 1000
        ? `${(data.market_size.value! / 1000).toFixed(1)}T`
        : `${data.market_size.value!.toFixed(1)}bn`}`
    : null

  const sizeSub = sizeValue != null ? `${marketSizeScopeNote(data.market_size)} · ${marketYearLabel(data.market_size.year)} · ${geographyLabel(data.market_size)} · published ${data.market_size.publication_date ?? 'date not stated'}` : null

  const evRevTitle = sourceTitleOrDomain(data.ev_revenue.source_title, data.ev_revenue.source_url)
  const evEbitdaTitle = sourceTitleOrDomain(data.ev_ebitda.source_title, data.ev_ebitda.source_url)
  const evRevValue = hasValidMultiple(data.ev_revenue.value) && evRevTitle && data.ev_revenue.source_url && data.ev_revenue.segment_scope ? `${data.ev_revenue.value!.toFixed(1)}x` : null
  const evEbitdaValue = hasValidMultiple(data.ev_ebitda.value) && evEbitdaTitle && data.ev_ebitda.source_url && data.ev_ebitda.segment_scope ? `${data.ev_ebitda.value!.toFixed(1)}x` : null
  const multipleSub = (field: typeof data.ev_revenue) => [field.segment_scope, geographyLabel(field), `published ${field.publication_date ?? 'date not stated'}`].filter(Boolean).join(' · ')

  const metrics = [
    { label: isMarketSizeProjection ? 'PROJECTED MARKET SIZE' : 'MARKET SIZE', value: sizeValue, sub: sizeSub, sourceName: data.market_size.source_name, sourceTitle: data.market_size.source_title, sourceUrl: data.market_size.source_url, publicationDate: data.market_size.publication_date, missingReason: `${data.searched?.sector ?? 'Sector'} market size ${fallbackGeography ?? 'requested geography'}: ${data.searched?.reasons.market_size ?? 'no qualifying sourced figure found'}.` },
    { label: 'PROJECTED CAGR', value: cagrValue, sub: cagrSub, sourceName: data.cagr.source_name, sourceTitle: data.cagr.source_title, sourceUrl: data.cagr.source_url, publicationDate: data.cagr.publication_date, missingReason: `${data.searched?.sector ?? 'Sector'} market CAGR ${fallbackGeography ?? 'requested geography'}: ${data.searched?.reasons.cagr ?? 'no segment-matched qualified figure found'}.` },
    { label: 'EV / REVENUE', value: evRevValue, sub: multipleSub(data.ev_revenue), sourceName: data.ev_revenue.source_name, sourceTitle: evRevTitle, sourceUrl: data.ev_revenue.source_url, publicationDate: data.ev_revenue.publication_date, missingReason: `${data.searched?.sector ?? 'Sector'} EV/revenue multiple: ${data.searched?.reasons.ev_revenue ?? 'no qualifying sourced figure found'}.` },
    { label: 'EV / EBITDA', value: evEbitdaValue, sub: multipleSub(data.ev_ebitda), sourceName: data.ev_ebitda.source_name, sourceTitle: evEbitdaTitle, sourceUrl: data.ev_ebitda.source_url, publicationDate: data.ev_ebitda.publication_date, missingReason: `${data.searched?.sector ?? 'Sector'} EV/EBITDA multiple: ${data.searched?.reasons.ev_ebitda ?? 'no qualifying sourced figure found'}.` },
  ]
  const displayMetrics = selectVisibleBenchmarkCards(metrics.map(metric => ({ ...metric, scopeLabel: metric.sub }))) as typeof metrics
  if (!displayMetrics.length) return null
  const displayNote = benchmarkDisplayNote(displayMetrics.length, metrics.length)
  const conflictNote = Object.values(data.conflict_notes ?? {}).find(Boolean)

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

      <div className="results-market-grid" style={{ gridTemplateColumns: `repeat(${displayMetrics.length}, minmax(0, 1fr))`, borderBottom: data.key_insight && data.key_insight_source?.url ? '1px solid var(--results-line)' : 'none' }}>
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
            />
          ))}
      </div>

      {displayNote && <div style={{ padding: '0 18px 12px', color: 'var(--ink-mute)', fontSize: 11 }}>{displayNote}</div>}
      {conflictNote && <div style={{ padding: '0 18px 12px', color: 'var(--ink-mute)', fontSize: 11 }}>{conflictNote}</div>}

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
