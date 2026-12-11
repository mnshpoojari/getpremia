'use client'

import { useEffect, useState, Suspense, useRef } from 'react'
import type { ReactNode, CSSProperties } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import MarketContextPanel from '@/components/MarketContextPanel'
import type { MarketContextResult } from '@/lib/queries/marketContext'
import { useAuth } from '@/contexts/AuthContext'
import { supabase } from '@/lib/supabase-client'
import { buildDeterministicSectorAnalysis } from '@/lib/thesis/deterministic'
import { postThesisInputs } from '@/lib/thesis/client'
import { normaliseThesisMarkdown } from '@/lib/thesis/format'
import { decodeTextTree } from '@/lib/thesis/displayText.js'
import { sourceGroups } from '@/lib/thesis/sourceGroups'
import type { SectorContext } from '@/lib/queries/sectorContext'
import { pluralize, resultsSectionState } from '@/lib/analysis/core'
import { cleanPrimerClaimText, dedupePrimerClaims } from '@/lib/queries/primerText.js'
import { signalDisplayState } from '@/lib/signalDisplay.js'
import SectorContextSection from '@/components/SectorContextSection'

function useIsMobile(breakpoint = 700) {
  const [isMobile, setIsMobile] = useState(false)
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < breakpoint)
    check()
    window.addEventListener('resize', check)
    return () => window.removeEventListener('resize', check)
  }, [breakpoint])
  return isMobile
}

interface Analysis {
  query: { sector: string; geography: string; scope: string; sub_sector: string; original: string; raw_query: string; provided_terms: string[] }
  evidence: { core90d: number; core180d: number; core12m: number; widenedSector12m: number; regionalDeals12m: number; regional12m: number; adjacent12m: number; corePrior90d: number; coreSources: number; itemsPassingRelevance: number }
  counts: { core30d: number; core90d: number; core180d: number; core12m: number; core12mChart: number; widenedSector12m: number; regionalDeals12m: number; regional12m: number; adjacent12m: number; dealSources: number; mediaItems30d: number; mediaItems90d: number; activeMonths: number; sourceCount: number; mediaSources: number; totalItemsTracked: number }
  classification: { direction: string; strength: string; scope: string; widenedCount: number; rule: string; scopeLabel: string; tier: string; lowDataMode: boolean; consensus: { state: string; colour: string; explanation: string }; assessment: { verdict: string; badge: string; confidence: number; displayNote: string | null; showRawVerdict: boolean }; thematicStage: { stage: string; meaning: string } }
  rules: Record<string, number>
  thresholds: { MIN_DEALS_FOR_DIRECTIONAL: number; MIN_DEALS_FOR_STAGE: number; MIN_SOURCES_FOR_STAGE: number; MIN_ACTIVE_MONTHS: number; MIN_CONFIDENCE_FOR_STAGE: number }
  context: SectorContext & { items: SectorContext['timeline'] }
  note?: string | null
  coverage: { sourceNames: string[]; dealSourceNames: string[]; mediaSourceNames: string[]; dealPublisherCount: number; mediaPublisherCount: number; feedHealth: { feed_url: string; consecutive_failures: number; region: string | null; sector: string | null; feed_role: string | null }[]; lanes: { deals: number; media: number; filings: number; policy: number; startupTrackers: number } }
  metrics: { averageMonthly12m: number; longestQuietGapMonths: number; windowDisagreement: string | null; analysisAsOf: string; expansionDescription: string | null; expansionTimedOut: boolean; velocityRatio: number; signalGap: number | null; showSignalGap: boolean; showDealTrend: boolean; evidenceConfidence: 'high' | 'medium' | 'low'; signalWindowLabel: string; contextWindowLabel: string; narrativeVelocity: { ratio: number; label: string; description: string }; premiaScore: number; dealMomentum: number | null; narrativeVelocityScore: number; signalStrength: 'Weak' | 'Moderate' | 'Dense' }
  deals: { chart: { month: string; deal_count: number; partial?: boolean }[]; tape: DealTapeItem[]; policy: LaneItem[]; filings: LaneItem[]; startupTrackers: LaneItem[] }
  market: MarketContextResult | null
  sources: { evidence: EvidenceItem[] }
  narrative: { premiaRead: string; fullAnalysis: string; fullAnalysisSources: ThesisSource[]; fullAnalysisInputs: Record<string, unknown>; why: string[]; threeThings: string[]; scenarioTriggers: { event: string; likelyImpact: string }[] }
  parties: { buyerComposition?: Record<string, number>; buyerCounts: Record<string, number>; buyerSampleCount: number; buyerNames: string[] }
}

type DealTapeItem = { title: string; url: string; published_date: string; source: string; tag?: string; value?: number | null; deal_value?: number | null; buyer_name?: string | null; target_name?: string | null; target_geography?: string | null; target_sector?: string | null; investor_geography?: string | null; sub_themes?: string[] }
type LaneItem = { title: string; url: string; published_date: string; source: string; tag?: string }
type EvidenceItem = { title: string; url: string; published_date: string; source: string; isTranslated?: boolean }


function SectorPrimer({ context, expanded = false }: { context: SectorContext; expanded?: boolean }) {
  const claimsBySection = context.primer.map(section => ({ ...section, claims: dedupePrimerClaims(section.claims) as typeof section.claims }))
  return <details open={expanded} className="results-card results-sector-primer" aria-labelledby="sector-primer-title" style={{ padding: '18px 20px' }}>
    <summary style={{ cursor: 'pointer', listStyle: 'none' }}>
      <div className="mini-label">BACKGROUND RESEARCH · NOT DEAL SIGNAL</div>
      <h2 id="sector-primer-title" className="serif" style={{ fontSize: 21, margin: '5px 0 0' }}>Sector primer</h2>
    </summary>
    {claimsBySection.some(section => section.claims.length) ? <div style={{ display: 'grid', gap: 14, marginTop: 14 }}>
      {claimsBySection.filter(section => section.claims.length).map(section => <div key={section.key}>
        <h3 className="serif" style={{ fontSize: 16, margin: '0 0 5px' }}>{section.title}</h3>
        {section.claims.map((claim, index) => <p key={`${section.key}-${index}`} style={{ margin: '0 0 7px', fontSize: 13, lineHeight: 1.65, color: 'var(--ink-soft)' }}>
          {!/^according to\b/i.test(cleanPrimerClaimText(claim.text)) && <>According to {claim.sourceIds.map(id => context.sources.find(source => source.id === id)?.source).filter(Boolean).join(' and ') || 'the cited source'}, </>}{cleanPrimerClaimText(claim.text)}{claim.sourceIds.map(id => <a key={id} href={`#sector-primer-source-${id}`} aria-label={`Source ${id}`} style={{ verticalAlign: 'super', fontSize: 9, marginLeft: 2, color: 'var(--results-gold)' }}>[{id}]</a>)}
        </p>)}
      </div>)}
    </div> : <p style={{ margin: '12px 0 0', color: 'var(--ink-mute)', fontSize: 12, lineHeight: 1.6 }}>No sourced background claims passed the source and date checks for this run. The benchmarks and dated timeline below remain available where sources were found.</p>}
    {context.sources.length > 0 && <details id="sector-primer-sources" style={{ marginTop: 14, borderTop: '1px solid var(--results-line)', paddingTop: 10 }}>
      <summary className="mini-label" style={{ cursor: 'pointer' }}>PRIMER SOURCES · {context.sources.length}</summary>
      <ol style={{ paddingLeft: 22, margin: '10px 0 0', display: 'grid', gap: 7 }}>
        {context.sources.map(source => <li key={source.id} id={`sector-primer-source-${source.id}`} style={{ fontSize: 11, lineHeight: 1.5, color: 'var(--ink-mute)' }}>
          <a href={source.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--ink-soft)' }}>{source.source}: {source.title}</a> · {source.date}
        </li>)}
      </ol>
    </details>}
  </details>
}

function SectorTimeline({ context }: { context: SectorContext }) {
  return <section className="results-card" aria-labelledby="sector-timeline-title" style={{ padding: '18px 20px' }}>
    <div className="mini-label">TRACKED SIGNAL + WIDER CONTEXT</div>
    <h2 id="sector-timeline-title" className="serif" style={{ fontSize: 21, margin: '5px 0 12px' }}>What&apos;s happened lately</h2>
    {context.timeline.length ? <div style={{ display: 'grid', gap: 9 }}>
      {context.timeline.map((item, index) => <a key={`${item.url}-${index}`} href={item.url} target="_blank" rel="noopener noreferrer" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 12, alignItems: 'start', padding: '10px 12px', border: '1px solid var(--results-line)', borderRadius: 10, textDecoration: 'none', color: 'inherit' }}>
        <span>
          <span style={{ display: 'block', fontSize: 13, lineHeight: 1.5 }}>{item.title}</span>
          <span style={{ display: 'block', fontSize: 10, color: 'var(--ink-mute)', marginTop: 3 }}>{item.source} · {item.date}</span>
        </span>
        <span className="results-pill" style={{ whiteSpace: 'nowrap' }}>{item.tag && item.tag !== item.tier ? `${item.tier} · ${item.tag}` : item.tier}</span>
      </a>)}
    </div> : <p style={{ margin: 0, color: 'var(--ink-mute)', fontSize: 12, lineHeight: 1.55 }}>No dated regional or adjacent developments passed the relevance checks for this search.</p>}
    <p style={{ margin: '10px 0 0', fontSize: 11, lineHeight: 1.5, color: 'var(--ink-mute)' }}>{context.searchSummary}</p>
  </section>
}

const STATE_META: Record<string, { color: string; bg: string; label: string; blurb: string }> = {
  'LIMITED COVERAGE': { color: 'var(--results-class-insufficient)', bg: 'var(--results-soft-blue)', label: 'Limited Coverage',
    blurb: 'Premia’s tracked sources captured few qualifying deals. The sections below separate tracked evidence from background context.' },
  'TOO EARLY TO CALL': { color: 'var(--results-class-directional)', bg: 'var(--results-paper)', label: 'Too Early to Call',
    blurb: 'A small number of qualifying deals is below the directional threshold. The sections below separate tracked evidence from background context.' },
  'INSUFFICIENT DATA': { color: 'var(--results-class-insufficient)', bg: 'var(--results-soft-blue)', label: 'Insufficient Data',
    blurb: 'Source coverage is too thin to make a reliable market call yet.' },
  'EARLY SIGNAL (LIMITED DATA)': { color: 'var(--results-class-directional)', bg: 'var(--results-paper)', label: 'Early signal · limited data',
    blurb: 'Relevant evidence exists in a wider window or scope; it does not establish a current market-wide trend.' },
  'DIRECTIONAL READ': { color: 'var(--results-class-directional)', bg: 'var(--results-paper)', label: 'Directional Read',
    blurb: 'A small sample points in this direction. Treat it as an early clue, not a confirmed market pattern.' },
  'EARLY SIGNAL': { color: 'var(--results-class-emerging)', bg: 'var(--results-soft-sage)', label: 'Early Signal',
    blurb: "Recent activity is outpacing media. The narrative hasn't formed yet — you're ahead of the page." },
  'CONSENSUS':    { color: 'var(--results-class-consensus)', bg: 'var(--results-soft-blue)', label: 'Consensus',
    blurb: 'Deals and coverage in lockstep. The theme is well-formed; most participants already see it.' },
  'HYPE':         { color: 'var(--results-class-crowded)', bg: 'var(--results-soft-coral)', label: 'Hype',
    blurb: 'Coverage is running ahead of capital. Narrative without follow-through — proceed with skepticism.' },
  'QUIET':        { color: 'var(--results-class-exploratory)', bg: 'var(--results-paper)', label: 'Limited tracked activity',
    blurb: 'Few recent deal and media signals appear in tracked sources; this does not describe total market activity.' },
  'ACTIVE':       { color: 'var(--results-class-consensus)', bg: 'var(--results-soft-blue)', label: 'Active',
    blurb: 'Strong, sustained deal activity in a well-established theme. Capital is actively deploying.' },
  'ESTABLISHED':  { color: 'var(--results-class-consensus)', bg: 'var(--results-soft-sage)', label: 'Established',
    blurb: 'A mature market with consistent recent activity. Opportunity is in differentiation, not discovery.' },
  'NARRATIVE':    { color: 'var(--results-class-crowded)', bg: 'var(--results-soft-lavender)', label: 'Narrative',
    blurb: 'Media coverage outpacing recent activity in a mature sector. Stories are getting ahead of reality.' },
  'COOLING':      { color: 'var(--results-class-exhausted)', bg: 'var(--results-paper)', label: 'Cooling',
    blurb: 'Activity is slowing. The theme had its run; deploy selectively if at all.' },
}

const STAGE_ACCENTS: Record<string, string> = {
  Directional: 'var(--results-class-directional)',
  Exploratory: 'var(--results-class-exploratory)',
  Emerging: 'var(--results-class-emerging)',
  Consensus: 'var(--results-class-consensus)',
  Crowded: 'var(--results-class-crowded)',
  Exhausted: 'var(--results-class-exhausted)',
}

// Renders a very small subset of markdown that the synthesis LLM tends to emit:
// **bold** spans, and lines starting with "* " as bullet items. Anything else
// is left as plain text. This avoids pulling in a full markdown parser for
// what is, in practice, a narrow and predictable output shape.
type ThesisSource = { n: number; id: string; type: string; source: string | null; url: string | null; date: string | null; text: string }

// Turns numbered markers like [2] into small superscript links to the matching source.
function renderWithCitations(text: string, keyPrefix: string, sources: ThesisSource[]): ReactNode[] {
  return text.split(/(\[\d{1,2}\]|\(est\.\))/g).map((part, i) => {
    if (part === '(est.)') return <span key={`${keyPrefix}-est${i}`} title="Approximate numeric figure estimated from general knowledge or derived by Premia; not a reported source value." style={{ color: 'var(--ink-mute)', fontSize: '.9em' }}>(est.)</span>
    const m = part.match(/^\[(\d{1,2})\]$/)
    const src = m ? sources.find(s => s.n === Number(m[1])) : undefined
    if (!src) return <span key={`${keyPrefix}-t${i}`}>{part}</span>
    const label = `${src.source ?? 'Source'}${src.date ? `, ${src.date}` : ''}`
    return (
      <sup key={`${keyPrefix}-c${i}`} style={{ fontSize: 10, marginLeft: 1 }}>
        <a href={`#thesis-source-${src.n}`} data-cite={src.n} title={label} aria-label={`Source ${src.n}: ${label}`} style={{ color: 'var(--results-midnight)', textDecoration: 'none' }}>[{src.n}]</a>
      </sup>
    )
  })
}

function ExternalLinkIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true" style={{ flex: '0 0 auto', marginLeft: 6, opacity: 0.6 }}>
      <path d="M5 2.5H2.5v7h7V7M7 2.5h2.5V5M9.5 2.5 5.5 6.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function SourceLineBody({ g }: { g: { n: number; publisher: string; title: string; hasTitle: boolean; date: string | null; url: string | null; headlineOnly: boolean } }) {
  const text = [g.publisher, g.hasTitle ? g.title : null, g.date].filter(Boolean).join(' · ')
  return (
    <>
      <span className="mono" style={{ flex: '0 0 auto', marginRight: 8, color: 'var(--ink-mute)' }}>[{g.n}]</span>
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{text}</span>
      {g.headlineOnly && <span className="mono" style={{ flex: '0 0 auto', marginLeft: 8, fontSize: 9.5, letterSpacing: '.08em', color: 'var(--ink-mute)', border: '1px solid var(--results-line)', borderRadius: 999, padding: '1px 6px' }}>headline</span>}
      {g.url && <ExternalLinkIcon />}
    </>
  )
}

// Collapsed by default; superscript clicks in the thesis open it and highlight one line.
function SourcesCard({ sources, open, onToggle, flash, hoveredSource }: { sources: ThesisSource[]; open: boolean; onToggle: () => void; flash: { n: number; id: number } | null; hoveredSource: number | null }) {
  const groups = sourceGroups(sources)
  const lineStyle: CSSProperties = { display: 'flex', alignItems: 'baseline', padding: '5px 8px', borderRadius: 6, fontSize: 12.5, lineHeight: 1.5, color: 'var(--ink-soft)', textDecoration: 'none' }
  return (
    <div id="thesis-sources" className="results-card sources-card" style={{ marginTop: 18, overflow: 'hidden' }}>
      <button
        type="button"
        className="sources-toggle"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls="thesis-sources-body"
        style={{ appearance: 'none', width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 18px', background: 'transparent', border: 0, cursor: 'pointer', color: 'var(--ink)', font: 'inherit', textAlign: 'left' }}
      >
        <span className="mini-label">SOURCES · {sources.length}</span>
        <svg className="sources-chevron" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path d="M3 5.25 7 9.25l4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div id="thesis-sources-body" className={`sources-body${open ? ' is-open' : ''}`}>
        <div className="sources-inner">
          <div style={{ padding: '0 14px 14px' }}>
            {groups.map(group => (
              <div key={group.label} style={{ marginTop: 6 }}>
                <div className="mini-label" style={{ color: 'var(--ink-mute)', padding: '6px 8px 2px', textTransform: 'none', letterSpacing: '.04em' }}>{group.label}</div>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {group.items.map(g => {
                    const flashing = flash?.n === g.n
                    return (
                      <li key={flashing ? `${g.n}-${flash?.id}` : g.n} id={`thesis-source-${g.n}`} className={`${flashing ? 'source-flash' : ''}${hoveredSource === g.n ? ' source-hover' : ''}`} style={{ borderRadius: 6 }}>
                        {g.url
                          ? <a href={g.url} target="_blank" rel="noopener noreferrer" className="source-line" style={lineStyle}><SourceLineBody g={g} /></a>
                          : <div style={lineStyle}><SourceLineBody g={g} /></div>}
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function renderInlineBold(text: string, keyPrefix: string, sources: ThesisSource[] = []): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={`${keyPrefix}-b${i}`}>{renderWithCitations(part.slice(2, -2), `${keyPrefix}-b${i}`, sources)}</strong>
    }
    return <span key={`${keyPrefix}-t${i}`}>{renderWithCitations(part, `${keyPrefix}-t${i}`, sources)}</span>
  })
}

function renderMarkdownParagraph(text: string, keyPrefix: string, sources: ThesisSource[] = []) {
  const trimmed = text.trim()
  const firstLine = trimmed.split('\n')[0].trim()
  const restOfBlock = trimmed.slice(firstLine.length).trim()

  // Section headings ("## Market Brief") and subheadings ("### The Reality")
  // get their own visual treatment. If a heading shares a block with body
  // text (no blank line between them), render the heading and recurse on
  // whatever text follows it, rather than swallowing both into one heading.
  if (firstLine.startsWith('## ') || firstLine.startsWith('### ')) {
    const isMainHeading = firstLine.startsWith('## ')
    const headingNode = isMainHeading ? (
      <h2 key={`${keyPrefix}-h`} className="results-thesis-heading">
        {firstLine.slice(3).trim()}
      </h2>
    ) : (
      <h3
        key={`${keyPrefix}-h`}
        className="results-thesis-subheading"
      >
        {firstLine.slice(4).trim()}
      </h3>
    )

    if (!restOfBlock) return headingNode
    return (
      <div key={keyPrefix}>
        {headingNode}
        {renderMarkdownParagraph(restOfBlock, `${keyPrefix}-body`, sources)}
      </div>
    )
  }

  const lines = text.split('\n').filter(l => l.trim().length > 0)
  const isBulletBlock = lines.length > 0 && lines.every(l => /^(?:\*|-|•)\s+/.test(l.trim()))
  const isNumberedBlock = lines.length > 0 && lines.every(l => /^\d+[.)]\s+/.test(l.trim()))

  if (isBulletBlock || isNumberedBlock) {
    const List = isNumberedBlock ? 'ol' : 'ul'
    return (
      <List key={keyPrefix} className="results-thesis-list">
        {lines.map((line, i) => (
          <li key={`${keyPrefix}-li${i}`}>
            {renderInlineBold(line.trim().replace(isNumberedBlock ? /^\d+[.)]\s+/ : /^(?:\*|-|•)\s+/, ''), `${keyPrefix}-${i}`, sources)}
          </li>
        ))}
      </List>
    )
  }

  return (
    <p key={keyPrefix} className="results-thesis-paragraph">
      {renderInlineBold(text, keyPrefix, sources)}
    </p>
  )
}

const ANALYSIS_STAGES = [
  'Scanning tracked sources',
  'Classifying deal signals',
  'Checking media coverage',
  'Benchmarking the sector',
  'Drafting the Premia read',
]

const LOADING_STATUS_LINES = [
  'Reading the available evidence',
  'Cross-checking deal sources',
  'Weighing signal strength',
  'Writing the Premia read',
]

const ANALYSIS_STAGE_DETAILS = [
  { detail: 'Verifying deal publishers and source coverage' },
  { detail: 'Evaluating transaction relevance and signal strength' },
  { detail: 'Reading 90-day regional context and mentions' },
  { detail: 'Market size, CAGR and valuation multiples' },
  { detail: 'Synthesizing the verdict and diligence brief' },
]

const LOADING_PROGRESS = [12, 40, 62, 82, 96, 100]

function loadingCurvePath(points: { x: number; y: number }[]) {
  if (points.length < 2) return ''
  let path = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[Math.min(points.length - 1, i + 2)]
    const c1x = p1.x + (p2.x - p0.x) / 6
    const c1y = p1.y + (p2.y - p0.y) / 6
    const c2x = p2.x - (p3.x - p1.x) / 6
    const c2y = p2.y - (p3.y - p1.y) / 6
    path += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
  }
  return path
}

function LiveLoadingChart({ ready }: { ready: boolean }) {
  const rustPathRef = useRef<SVGPathElement>(null)
  const goldPathRef = useRef<SVGPathElement>(null)
  const areaPathRef = useRef<SVGPathElement>(null)
  const dotRef = useRef<SVGCircleElement>(null)
  const trailRefs = useRef<(SVGCircleElement | null)[]>([])
  const currentPointsRef = useRef<{ rust: { x: number; y: number }[]; gold: { x: number; y: number }[] } | null>(null)

  useEffect(() => {
    const rustPath = rustPathRef.current
    const goldPath = goldPathRef.current
    const areaPath = areaPathRef.current
    const dot = dotRef.current
    if (!rustPath || !goldPath || !areaPath || !dot) return

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const count = 32
    const width = 432
    const makePoints = (time: number, line: 'rust' | 'gold') => Array.from({ length: count + 1 }, (_, index) => {
      const progress = index / count
      const x = 4 + width * progress
      const phase = progress * Math.PI * 2
      if (line === 'rust') {
        const y = 48 - progress * 23
          + Math.sin(phase * 1.15 + time * .92) * 5
          + Math.sin(phase * 2.1 - time * .63 + .8) * 2.4
          + Math.sin(phase * .62 + time * 1.11 + 1.4) * 1.3
        return { x, y }
      }
      const y = 58 - progress * 23
        + Math.sin(phase * .86 - time * .71 + .5) * 3
        + Math.sin(phase * 1.7 + time * .54 + 2) * 1.5
      return { x, y }
    })

    const calmPoints = {
      rust: Array.from({ length: count + 1 }, (_, index) => ({ x: 4 + width * index / count, y: 49 - index / count * 29 })),
      gold: Array.from({ length: count + 1 }, (_, index) => ({ x: 4 + width * index / count, y: 57 - index / count * 27 })),
    }
    const initial = currentPointsRef.current ?? { rust: makePoints(0, 'rust'), gold: makePoints(0, 'gold') }
    currentPointsRef.current = initial
    rustPath.setAttribute('d', loadingCurvePath(initial.rust))
    goldPath.setAttribute('d', loadingCurvePath(initial.gold))
    areaPath.setAttribute('d', `${loadingCurvePath(initial.rust)} L 436 70 L 4 70 Z`)

    if (reduceMotion) {
      rustPath.style.strokeDashoffset = '0'
      goldPath.style.strokeDashoffset = '0'
      dot.setAttribute('opacity', '0')
      trailRefs.current.forEach(trail => trail?.setAttribute('opacity', '0'))
      return
    }

    let frame = 0
    let elapsed = 0
    let readyElapsed = 0
    const readyStart = initial
    let lastTime: number | null = null
    let disposed = false

    const update = (now: number) => {
      if (disposed || document.hidden) return
      const delta = lastTime === null ? 0 : Math.min(now - lastTime, 50)
      elapsed += delta
      if (ready) readyElapsed += delta
      lastTime = now
      if (ready) {
        const progress = Math.min(1, readyElapsed / 500)
        const ease = 1 - Math.pow(1 - progress, 3)
        const blend = (from: { x: number; y: number }[], to: { x: number; y: number }[]) => from.map((point, index) => ({ x: point.x, y: point.y + (to[index].y - point.y) * ease }))
        const rustPoints = blend(readyStart.rust, calmPoints.rust)
        const goldPoints = blend(readyStart.gold, calmPoints.gold)
        const rustD = loadingCurvePath(rustPoints)
        rustPath.setAttribute('d', rustD)
        goldPath.setAttribute('d', loadingCurvePath(goldPoints))
        areaPath.setAttribute('d', `${rustD} L 436 70 L 4 70 Z`)
        currentPointsRef.current = { rust: rustPoints, gold: goldPoints }
        dot.setAttribute('opacity', '0')
        trailRefs.current.forEach(trail => trail?.setAttribute('opacity', '0'))
        if (progress < 1) frame = window.requestAnimationFrame(update)
        return
      }
      const morphTime = Math.max(0, elapsed - 800) / 1000
      const rustPoints = makePoints(morphTime, 'rust')
      const goldPoints = makePoints(morphTime, 'gold')
      const rustD = loadingCurvePath(rustPoints)
      rustPath.setAttribute('d', rustD)
      goldPath.setAttribute('d', loadingCurvePath(goldPoints))
      areaPath.setAttribute('d', `${rustD} L 436 70 L 4 70 Z`)
      currentPointsRef.current = { rust: rustPoints, gold: goldPoints }
      rustPath.style.strokeDashoffset = elapsed < 800 ? String(1 - elapsed / 800) : '0'
      goldPath.style.strokeDashoffset = elapsed < 800 ? String(1 - Math.max(0, elapsed - 100) / 800) : '0'

      const travel = (elapsed % 4000) / 4000
      const dotIndex = travel * count
      const left = Math.floor(dotIndex)
      const right = Math.min(count, left + 1)
      const fraction = dotIndex - left
      const y = rustPoints[left].y + (rustPoints[right].y - rustPoints[left].y) * fraction
      dot.setAttribute('cx', String(4 + width * travel))
      dot.setAttribute('cy', String(y))
      trailRefs.current.forEach((trail, index) => {
        if (!trail) return
        const trailProgress = Math.max(0, travel - (index + 1) * .012)
        const trailPosition = trailProgress * count
        const trailLeft = Math.floor(trailPosition)
        const trailRight = Math.min(count, trailLeft + 1)
        const trailFraction = trailPosition - trailLeft
        const trailY = rustPoints[trailLeft].y + (rustPoints[trailRight].y - rustPoints[trailLeft].y) * trailFraction
        trail.setAttribute('cx', String(4 + width * trailProgress))
        trail.setAttribute('cy', String(trailY))
        trail.setAttribute('opacity', travel < (index + 1) * .012 ? '0' : String(.28 - index * .07))
      })

      frame = window.requestAnimationFrame(update)
    }

    const start = () => {
      if (!document.hidden && !disposed && !frame) {
        lastTime = null
        frame = window.requestAnimationFrame(update)
      }
    }
    const pause = () => {
      if (frame) window.cancelAnimationFrame(frame)
      frame = 0
      lastTime = null
    }
    const handleVisibility = () => document.hidden ? pause() : start()
    document.addEventListener('visibilitychange', handleVisibility)
    start()
    return () => {
      disposed = true
      pause()
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [ready])

  return (
    <svg className={`analysis-loading-chart${ready ? ' is-ready' : ''}`} viewBox="0 0 440 78" aria-hidden="true">
      <defs>
        <linearGradient id="analysis-rust-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--results-rust-light)" stopOpacity=".18" />
          <stop offset="100%" stopColor="var(--results-rust-light)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path className="analysis-loading-grid" d="M4 20H436 M4 35H436 M4 49H436" />
      <path className="analysis-loading-chart-track" d="M2 70H438" />
      <path ref={areaPathRef} className="analysis-loading-chart-area" d="" />
      <path ref={rustPathRef} className="analysis-loading-chart-rust" pathLength="1" d="" />
      <path ref={goldPathRef} className="analysis-loading-chart-gold" pathLength="1" d="" />
      {[0, 1, 2].map(index => <circle key={index} ref={node => { trailRefs.current[index] = node }} className="analysis-loading-trail" r={index === 0 ? 2 : 1.5} />)}
      <circle ref={dotRef} className="analysis-loading-live-dot" r="3" />
    </svg>
  )
}

function AnalysisLoadingScreen({ sector, stage, leaving = false, onCancel }: { sector: string; stage: number; leaving?: boolean; onCancel?: () => void }) {
  const [statusIndex, setStatusIndex] = useState(0)
  const [statusVisible, setStatusVisible] = useState(true)
  const [telemetry, setTelemetry] = useState({ sources: 0, filings: 0, trackers: 0 })
  const telemetryRef = useRef(telemetry)
  const ready = stage >= ANALYSIS_STAGES.length
  const progress = LOADING_PROGRESS[Math.min(stage, LOADING_PROGRESS.length - 1)]

  useEffect(() => {
    const targets = [
      { sources: 4, filings: 0, trackers: 0 },
      { sources: 18, filings: 62, trackers: 100 },
      { sources: 18, filings: 62, trackers: 100 },
      { sources: 18, filings: 62, trackers: 100 },
      { sources: 18, filings: 62, trackers: 100 },
      { sources: 18, filings: 62, trackers: 100 },
    ][Math.min(stage, 5)]
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduceMotion) {
      const frame = window.requestAnimationFrame(() => {
        telemetryRef.current = targets
        setTelemetry(targets)
      })
      return () => window.cancelAnimationFrame(frame)
    }

    let frame = 0
    const startedAt = performance.now()
    const start = telemetryRef.current
    const update = (now: number) => {
      const amount = Math.min(1, (now - startedAt) / 500)
      const eased = 1 - Math.pow(1 - amount, 3)
      const next = {
        sources: Math.round(start.sources + (targets.sources - start.sources) * eased),
        filings: Math.round(start.filings + (targets.filings - start.filings) * eased),
        trackers: Math.round(start.trackers + (targets.trackers - start.trackers) * eased),
      }
      telemetryRef.current = next
      setTelemetry(next)
      if (amount < 1) frame = window.requestAnimationFrame(update)
    }
    frame = window.requestAnimationFrame(update)
    return () => window.cancelAnimationFrame(frame)
  }, [stage])

  useEffect(() => {
    if (ready) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let fadeTimer = 0
    const timer = window.setInterval(() => {
      setStatusVisible(false)
      fadeTimer = window.setTimeout(() => {
        setStatusIndex(index => (index + 1) % LOADING_STATUS_LINES.length)
        setStatusVisible(true)
      }, 200)
    }, 2500)
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(fadeTimer)
    }
  }, [ready])

  return (
    <div className={`analysis-loading-screen${leaving ? ' is-leaving' : ''}`} aria-label={`Analysing ${sector}`}>
      <div className="analysis-loading-shell">
        <header className="analysis-loading-header">
          <div className="analysis-loading-brand-row">
            <div className="analysis-loading-wordmark serif">Premia<span>·</span></div>
            <span className="analysis-loading-header-divider" aria-hidden="true">/</span>
            <div className="analysis-loading-query">
              <span className="mono">Query</span>
              <strong>{sector}</strong>
            </div>
          </div>
          {onCancel && <button type="button" className="analysis-loading-cancel" onClick={onCancel}><span aria-hidden="true">×</span> Cancel analysis</button>}
        </header>

        <main className="analysis-loading-main">
          <div className="analysis-loading-heading">
            <div className="analysis-loading-kicker mono">Sector Intelligence · Live Synthesis</div>
            <h1 className="analysis-loading-sector serif">{sector}</h1>
            <p>Cross-referencing tracked deal publishers, exchange filings, and regional sector benchmarks.</p>
          </div>

          <section className="analysis-loading-dossier">
            <div className="analysis-loading-pipeline">
              <div className="analysis-loading-panel-heading">
                <span className="mono">Analysis Pipeline</span>
                <span className="mono analysis-loading-step-count">Step {Math.min(stage + 1, ANALYSIS_STAGES.length)} of {ANALYSIS_STAGES.length}</span>
              </div>
              <ol
                className="analysis-loading-stages"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={ANALYSIS_STAGES.length}
                aria-valuenow={stage}
                aria-valuetext={ready ? 'Analysis ready' : `${stage} of ${ANALYSIS_STAGES.length} steps complete; ${ANALYSIS_STAGES[Math.min(stage, ANALYSIS_STAGES.length - 1)]} in progress`}
              >
                {ANALYSIS_STAGES.map((label, index) => {
                  const complete = index < stage
                  const active = index === stage
                  return (
                    <li key={label} className={`analysis-loading-step${complete ? ' is-complete' : active ? ' is-active' : ''}`} style={{ '--step-index': index } as CSSProperties} aria-current={active ? 'step' : undefined}>
                      <span className="analysis-loading-step-marker" aria-hidden="true">
                        {complete ? <span>✓</span> : active ? <i /> : index + 1}
                      </span>
                      <span className="analysis-loading-step-copy">
                        <strong>{label}</strong>
                        <small>{ANALYSIS_STAGE_DETAILS[index].detail}</small>
                      </span>
                    </li>
                  )
                })}
              </ol>
            </div>

            <div className="analysis-loading-telemetry">
              <div className="analysis-loading-panel-heading">
                <span className="mono">Live Evidence Telemetry</span>
                <span className="analysis-loading-streaming mono">Streaming</span>
              </div>
              <div className="analysis-loading-counters" aria-live="polite">
                <div><strong>{telemetry.sources}</strong><span className="mono">Sources</span></div>
                <div><strong>{telemetry.filings}</strong><span className="mono">Filings</span></div>
                <div><strong>{telemetry.trackers}</strong><span className="mono">Tracker Items</span></div>
              </div>
              <div className="analysis-loading-chart-heading">
                <span className="mono">12-Month Signal Density</span>
                <span><i className="analysis-loading-deals-dot" /> <span className="mono">Deals</span><i className="analysis-loading-context-dot" /> <span className="mono">Context</span></span>
              </div>
              <LiveLoadingChart ready={ready} />
              <div className="analysis-loading-publishers">
                <span className="mono">Ingesting:</span>
                {['Reuters', 'BSE India', 'Entrackr', 'Siblis Research'].map(publisher => <span key={publisher}>{publisher}</span>)}
              </div>
            </div>
          </section>
        </main>

        <footer className="analysis-loading-footer">
          <div className="analysis-loading-progress-track" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>
          <div>
            <p className={`analysis-loading-note${ready ? ' is-ready' : ''}`} aria-live="polite" aria-atomic="true">
              <span className={`analysis-loading-note-copy${statusVisible || ready ? ' is-visible' : ''}`} aria-label={ready ? 'Ready' : `${LOADING_STATUS_LINES[statusIndex]}...`}>
                {ready ? 'Ready' : LOADING_STATUS_LINES[statusIndex]}
                {!ready && <span className="analysis-loading-ellipsis" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>}
              </span>
            </p>
            <span className="analysis-loading-remaining mono">{ready ? 'Complete' : `~${Math.max(1, 6 - stage)}s remaining`}</span>
          </div>
        </footer>
      </div>
    </div>
  )
}

// ── Skeleton components ───────────────────────────────────────────────────────

const SH = { background: 'var(--results-skeleton)', borderRadius: 4 } as const
// Leave headroom under the /api/thesis 60s function limit so the browser does
// not discard a repaired synthesis just before the server returns it.
const THESIS_REQUEST_TIMEOUT_MS = 55_000

function SkeletonVerdict({ isMobile }: { isMobile: boolean }) {
  return (
    <section style={{ background: 'var(--results-soft-blue)', border: '1px solid var(--results-line)', borderRadius: 14, padding: isMobile ? '18px 20px' : '24px 28px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <div className="shimmer" style={{ ...SH, width: 12, height: 12, borderRadius: '50%' }} />
        <div className="shimmer" style={{ ...SH, width: 160, height: 26 }} />
      </div>
      <div className="shimmer" style={{ ...SH, width: '78%', height: 13, marginBottom: 7 }} />
      <div className="shimmer" style={{ ...SH, width: '55%', height: 13, marginBottom: 22 }} />
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4,1fr)', background: 'var(--results-surface)', border: '1px solid var(--results-line)', borderRadius: 12 }}>
        {[0,1,2,3].map(i => (
          <div key={i} style={{
            padding: isMobile ? '12px 14px' : '14px 18px',
            borderRight: isMobile ? (i%2===0 ? '1px dashed var(--results-line)' : 'none') : (i<3 ? '1px dashed var(--results-line)' : 'none'),
            borderBottom: isMobile && i<2 ? '1px dashed var(--results-line)' : 'none',
          }}>
            <div className="shimmer" style={{ ...SH, width: 56, height: 9, marginBottom: 9 }} />
            <div className="shimmer" style={{ ...SH, width: 44, height: isMobile ? 24 : 30, marginBottom: 7 }} />
            <div className="shimmer" style={{ ...SH, width: 72, height: 9 }} />
          </div>
        ))}
      </div>
      <div className="shimmer" style={{ ...SH, width: '88%', height: 12, marginTop: 16 }} />
    </section>
  )
}

function SkeletonChart({ isMobile }: { isMobile: boolean }) {
  return (
    <section style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 280px', gap: 16 }}>
      <div className="paper" style={{ padding: '20px 22px' }}>
        <div className="shimmer" style={{ ...SH, width: 130, height: 9, marginBottom: 8 }} />
        <div className="shimmer" style={{ ...SH, width: 110, height: 17, marginBottom: 18 }} />
        <div style={{ position: 'relative', height: 190, borderRadius: 8, overflow: 'hidden', background: 'var(--results-soft-blue)' }}>
          <div className="shimmer" style={{ position: 'absolute', inset: 0, background: 'rgba(36,35,31,.05)' }} />
          {[0.25, 0.5, 0.75].map((y, i) => (
            <div key={i} style={{ position: 'absolute', left: 36, right: 0, top: `${y * 100}%`, height: 1, background: 'var(--results-line)' }} />
          ))}
        </div>
        <div className="shimmer" style={{ ...SH, width: '70%', height: 10, marginTop: 10 }} />
      </div>
      <div className="paper" style={{ padding: '18px 20px' }}>
        <div className="shimmer" style={{ ...SH, width: 100, height: 9, marginBottom: 8 }} />
        <div className="shimmer" style={{ ...SH, width: 120, height: 20, marginBottom: 8 }} />
        <div className="shimmer" style={{ ...SH, width: '85%', height: 11, marginBottom: 18 }} />
        {[0,1,2,3].map(i => (
          <div key={i} style={{ display: 'grid', gridTemplateColumns: '100px 1fr 36px', gap: 10, padding: '9px 0', borderBottom: '1px dashed var(--results-line)' }}>
            <div className="shimmer" style={{ ...SH, height: 7 }} />
            <div className="shimmer" style={{ ...SH, height: 7 }} />
            <div className="shimmer" style={{ ...SH, height: 7 }} />
          </div>
        ))}
      </div>
    </section>
  )
}

function AnimatedCount({ value }: { value: number }) {
  const [count, setCount] = useState(0)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const node = ref.current
    if (!node) return
    let frame = 0
    let observer: IntersectionObserver | null = null
    const start = () => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setCount(value)
        return
      }
      const began = performance.now()
      const tick = (now: number) => {
        const progress = Math.min(1, (now - began) / 800)
        const eased = 1 - Math.pow(1 - progress, 3)
        setCount(Math.round(value * eased))
        if (progress < 1) frame = requestAnimationFrame(tick)
      }
      frame = requestAnimationFrame(tick)
    }
    if ('IntersectionObserver' in window) {
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        observer?.disconnect()
        start()
      }, { threshold: 0.25 })
      observer.observe(node)
    } else start()
    return () => { observer?.disconnect(); cancelAnimationFrame(frame) }
  }, [value])
  return <span ref={ref} aria-label={String(value)}>{count}</span>
}

function SkeletonNarrative() {
  return (
    <section className="paper" style={{ padding: '22px 26px' }}>
      <div className="shimmer" style={{ ...SH, width: 120, height: 9, marginBottom: 14 }} />
      <div style={{ borderLeft: '2px solid var(--results-line)', paddingLeft: 18 }}>
        {[100, 92, 98, 75, 100, 88, 60].map((w, i) => (
          <div key={i} className="shimmer" style={{ ...SH, width: `${w}%`, height: 13, marginBottom: 9 }} />
        ))}
      </div>
    </section>
  )
}

function SkeletonEvidence() {
  return (
    <section>
      <div className="shimmer" style={{ ...SH, width: 160, height: 9, marginBottom: 6 }} />
      <div className="shimmer" style={{ ...SH, width: 220, height: 19, marginBottom: 16 }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {[0,1,2].map(i => (
          <div key={i} style={{ background: 'var(--results-surface)', border: '1px solid var(--results-line)', borderRadius: 12, padding: '14px 18px' }}>
            <div className="shimmer" style={{ ...SH, width: `${[78,65,82][i]}%`, height: 13, marginBottom: 9 }} />
            <div style={{ display: 'flex', gap: 14 }}>
              <div className="shimmer" style={{ ...SH, width: 90, height: 9 }} />
              <div className="shimmer" style={{ ...SH, width: 66, height: 9 }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

// ── MiniLineChart ─────────────────────────────────────────────────────────────

function monotonePath(points: { x: number; y: number }[]) {
  if (points.length < 2) return ''

  const slopes: number[] = []
  const tangents: number[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const dx = points[i + 1].x - points[i].x
    slopes[i] = (points[i + 1].y - points[i].y) / dx
  }

  tangents[0] = slopes[0]
  for (let i = 1; i < points.length - 1; i++) {
    tangents[i] = slopes[i - 1] * slopes[i] <= 0
      ? 0
      : (slopes[i - 1] + slopes[i]) / 2
  }
  tangents[points.length - 1] = slopes[slopes.length - 1]

  for (let i = 0; i < slopes.length; i++) {
    if (slopes[i] === 0) {
      tangents[i] = 0
      tangents[i + 1] = 0
      continue
    }
    const a = tangents[i] / slopes[i]
    const b = tangents[i + 1] / slopes[i]
    const magnitude = a * a + b * b
    if (magnitude > 9) {
      const scale = 3 / Math.sqrt(magnitude)
      tangents[i] = scale * a * slopes[i]
      tangents[i + 1] = scale * b * slopes[i]
    }
  }

  let path = `M ${points[0].x} ${points[0].y}`
  for (let i = 0; i < points.length - 1; i++) {
    const third = (points[i + 1].x - points[i].x) / 3
    path += ` C ${points[i].x + third} ${points[i].y + tangents[i] * third}`
      + ` ${points[i + 1].x - third} ${points[i + 1].y - tangents[i + 1] * third}`
      + ` ${points[i + 1].x} ${points[i + 1].y}`
  }
  return path
}

function niceTicks(max: number, target = 5) {
  const rough = Math.max(max, 1) / target
  // Deal counts are discrete. Never create fractional y-axis ticks when the
  // chart only contains one or two deals.
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(rough, 1)))
  const step = [1, 2, 5, 10].map(value => value * magnitude).find(value => value >= rough) ?? 1
  const top = Math.ceil(Math.max(max, 1) / step) * step
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step)
}

function MiniLineChart({ data, deals }: { data: { month: string; deal_count: number; partial?: boolean }[]; deals: DealTapeItem[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const W = 600, H = 236
  const PAD = { l: 38, r: 14, t: 18, b: 32 }
  const w = W - PAD.l - PAD.r
  const h = H - PAD.t - PAD.b
  const n = data.length
  if (n === 0) return <div style={{ height: H, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ink-mute)', fontSize: 13 }}>No chart data available.</div>

  const counts = data.map(d => d.deal_count)
  const months = data.map(d => d.month)
  const ticks = niceTicks(Math.max(...counts, 0))
  const yMax = ticks[ticks.length - 1]
  const X = (i: number) => PAD.l + (w * (n <= 1 ? 0.5 : i / (n - 1)))
  const Y = (v: number) => PAD.t + h - (v / yMax) * h
  const points = counts.map((count, index) => ({ x: X(index), y: Y(count) }))
  const completePoints = points.filter((_, index) => !data[index].partial)
  const line = monotonePath(completePoints)
  const area = completePoints.length > 0
    ? `${line} L ${completePoints[completePoints.length - 1].x} ${Y(0)} L ${completePoints[0].x} ${Y(0)} Z`
    : ''
  const averagePoints = counts.flatMap((_, index) => {
    if (data[index].partial) return []
    const window = counts
      .slice(0, index + 1)
      .filter((_, monthIndex) => !data[monthIndex].partial)
      .slice(-3)
    return [{ x: X(index), y: Y(window.reduce((sum, count) => sum + count, 0) / window.length) }]
  })
  const averageLine = monotonePath(averagePoints)
  const total = counts.reduce((sum, count) => sum + count, 0)
  const peak = Math.max(...counts)
  const peakIndex = counts.indexOf(peak)

  const updateHover = (clientX: number) => {
    if (!svgRef.current) return
    const r = svgRef.current.getBoundingClientRect()
    const scale = W / r.width
    const k = Math.max(0, Math.min(1, ((clientX - r.left) * scale - PAD.l) / w))
    setHover(Math.round(k * (n - 1)))
  }
  const tooltipX = hover === null
    ? 0
    : Math.min(Math.max(X(hover) - 110, PAD.l), W - PAD.r - 220)
  const tooltipY = hover === null ? 0 : Math.max(2, Math.min(H - 76, Y(counts[hover]) - 82))
  const headlines = hover === null ? [] : deals.filter(deal => {
    const date = new Date(deal.published_date)
    return !Number.isNaN(date.getTime()) && date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) === months[hover]
  }).slice(0, 2)

  return (
    <>
    <svg ref={svgRef} width="100%" viewBox={`0 0 ${W} ${H}`}
    role="group" aria-label={`Deal signals chart: ${total} deal signals across ${n} months. Use arrow keys to inspect months.`}
      onMouseMove={event => updateHover(event.clientX)}
      onTouchMove={event => {
        const touch = event.touches[0]
        if (touch) updateHover(touch.clientX)
      }}
      onMouseLeave={() => setHover(null)}
      onTouchEnd={() => setHover(null)}
      style={{ display: 'block', cursor: 'crosshair', touchAction: 'pan-y' }}>
      <defs>
        <linearGradient id="activityArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--results-terra)" stopOpacity=".18" />
          <stop offset="100%" stopColor="var(--results-terra)" stopOpacity=".01" />
        </linearGradient>
      </defs>
      {ticks.map(value => (
        <g key={value}>
          <line x1={PAD.l} x2={W - PAD.r} y1={Y(value)} y2={Y(value)}
            stroke="rgba(43,37,32,.09)" strokeDasharray={value === 0 ? undefined : '3 4'} />
          <text x={PAD.l - 8} y={Y(value) + 3} textAnchor="end"
            fontFamily="var(--font-mono, monospace)" fontSize="10" fill="rgba(43,37,32,.48)">{value}</text>
        </g>
      ))}
      {months.map((m, i) => {
        if (n > 6 && i % 2 !== 0 && i !== n - 1) return null
        return <text key={i} x={X(i)} y={H - 8} textAnchor="middle" fontFamily="var(--font-mono, monospace)" fontSize="10" fill="rgba(43,37,32,.48)">{m.split(' ')[0]}</text>
      })}
      {points.map((point, index) => {
        const barWidth = (w / Math.max(n, 1)) * 0.48
        return (
          <rect key={index} x={point.x - barWidth / 2} y={point.y} width={barWidth}
            height={Math.max(0, Y(0) - point.y)} rx="2"
            fill="var(--results-terra)" opacity={hover === index ? '.14' : '.055'} />
        )
      })}
      <path d={area} fill="url(#activityArea)" />
      <path d={averageLine} stroke="var(--results-gold)" strokeWidth="1.5" fill="none"
        strokeDasharray="5 4" strokeLinecap="round" opacity=".9" />
      <path className="results-activity-line" pathLength="1" d={line} stroke="var(--results-terra)" strokeWidth="2.4" fill="none" strokeLinejoin="round" strokeLinecap="round" />
      {data[0]?.partial && points[1] && (
        <line x1={points[0].x} y1={points[0].y} x2={points[1].x} y2={points[1].y}
          stroke="var(--results-terra)" strokeWidth="2.4" strokeDasharray="4 4" />
      )}
      {data[n - 1]?.partial && points[n - 2] && (
        <line x1={points[n - 2].x} y1={points[n - 2].y} x2={points[n - 1].x} y2={points[n - 1].y}
          stroke="var(--results-terra)" strokeWidth="2.4" strokeDasharray="4 4" />
      )}
      {counts.map((v, i) => (
        <circle key={i} data-chart-point cx={X(i)} cy={Y(v)} r={hover === i ? 5 : i === peakIndex ? 4 : 2.7}
          fill="var(--results-surface)" stroke="var(--results-terra)" strokeWidth="1.8"
          strokeDasharray={data[i].partial ? '2 2' : undefined}
          role="button" tabIndex={0}
          aria-label={`${months[i]}: ${counts[i]} deal signals${data[i].partial ? ', partial month' : ''}`}
          onFocus={() => setHover(i)}
          onClick={() => setHover(i)}
          onKeyDown={event => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              event.preventDefault()
              const points = event.currentTarget.ownerSVGElement?.querySelectorAll<SVGCircleElement>('[data-chart-point]')
              const nextIndex = Math.max(0, Math.min(n - 1, i + (event.key === 'ArrowRight' ? 1 : -1)))
              points?.[nextIndex]?.focus()
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              setHover(i)
            } else if (event.key === 'Escape') {
              setHover(null)
              event.currentTarget.blur()
            }
          }} />
      ))}
      {hover !== null && (
        <g>
          <line x1={X(hover)} x2={X(hover)} y1={PAD.t} y2={Y(0)}
            stroke="rgba(43,37,32,.35)" strokeDasharray="2 3" />
          <circle cx={X(hover)} cy={Y(counts[hover])} r="6" fill="none" stroke="var(--results-terra)" strokeOpacity=".3" />
          <g transform={`translate(${tooltipX},${tooltipY})`}>
            <rect width="220" height={headlines.length ? 72 : 44} rx="7" fill="var(--results-midnight)" />
            <text x="10" y="17" fontFamily="var(--font-mono, monospace)" fontSize="10" fill="var(--results-anchor-text)">
              {months[hover]}{data[hover].partial ? ' · partial' : ''}
            </text>
            <text x="10" y="34" fontFamily="var(--font-sans, sans-serif)" fontSize="12" fontWeight="600" fill="var(--results-anchor-text)">
              {counts[hover]} deal signal{counts[hover] === 1 ? '' : 's'}
            </text>
            {headlines.map((deal, index) => (
              <text key={`${deal.url}-${index}`} x="10" y={50 + index * 13} fontFamily="var(--font-sans, sans-serif)" fontSize="9" fill="var(--results-anchor-muted)">
                {deal.title.length > 34 ? `${deal.title.slice(0, 33)}…` : deal.title}
              </text>
            ))}
          </g>
        </g>
      )}
    </svg>
    <span className="sr-only" aria-live="polite">
        {hover === null ? '' : `${months[hover]}: ${counts[hover]} deal signals${data[hover].partial ? ', partial month' : ''}.`}
    </span>
    </>
  )
}

function ActivityChartStats({ data, total12m }: { data: { month: string; deal_count: number; partial?: boolean }[]; total12m?: number }) {
  const total = total12m ?? data.reduce((sum, item) => sum + item.deal_count, 0)
  const complete = data.filter(item => !item.partial)
  const values = complete.map(item => item.deal_count)
  const average = total / 12
  const peak = complete.reduce<(typeof complete)[number] | undefined>(
    (best, item) => !best || item.deal_count > best.deal_count ? item : best,
    undefined
  )
  const recentTotal = values.slice(-3).reduce((sum, value) => sum + value, 0)
  const priorTotal = values.slice(-6, -3).reduce((sum, value) => sum + value, 0)
  const trend = priorTotal > 0 ? Math.round(((recentTotal - priorTotal) / priorTotal) * 100) : null
  const number = (value: number) => value > 0 && value < 1 ? value.toFixed(1) : String(Math.round(value))
  const quietGap = (() => {
    let current = 0
    let longest = 0
    for (const item of data) { current = item.deal_count === 0 ? current + 1 : 0; longest = Math.max(longest, current) }
    return longest
  })()

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 22px', margin: '10px 0 2px' }}>
      {[
        { value: String(total), label: '12-month signals' },
        { value: number(average), label: 'avg / month' },
        { value: String(quietGap), label: 'longest no-deal interval · months' },
        { value: peak ? peak.month.split(' ')[0] : '—', label: peak ? `peak · ${peak.deal_count}` : 'peak' },
      ].map(stat => (
        <div key={stat.label} style={{ display: 'flex', flexDirection: 'column', minWidth: 58 }}>
          <span className="num" style={{ fontSize: 17, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>{stat.value}</span>
          <span style={{ fontSize: 10, color: 'var(--ink-mute)' }}>{stat.label}</span>
        </div>
      ))}
      {trend !== null && (
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 92 }}>
          <span style={{ fontSize: 14, fontWeight: 700, lineHeight: 1.2, color: trend >= 0 ? 'var(--results-sage)' : 'var(--results-terra)' }}>
            {trend >= 0 ? '↑' : '↓'} {Math.abs(trend)}%
          </span>
          <span style={{ fontSize: 10, color: 'var(--ink-mute)' }}>last 3 vs prior 3 mo</span>
        </div>
      )}
    </div>
  )
}

type DealLane = 'Strategic acquisition' | 'Growth investment' | 'Other'
const DEAL_LANES: { name: DealLane; color: string }[] = [
  { name: 'Strategic acquisition', color: 'var(--results-sage)' },
  { name: 'Growth investment', color: 'var(--results-growth)' },
  { name: 'Other', color: 'var(--results-slate)' },
]

function dealLane(title: string): DealLane {
  const text = title.toLowerCase()
  if (/acquir|acquisition|merger|merges|buyout|take private/.test(text)) return 'Strategic acquisition'
  if (/funding|raises|raised|series [a-f]|venture capital|growth equity|seed round|backs/.test(text)) return 'Growth investment'
  return 'Other'
}

function ResearchLanePanel({ title, items, empty = 'No items found in this window.' }: { title: string; items: LaneItem[]; empty?: string }) {
  return <section className="results-card" aria-label={title} style={{ padding: '14px 16px' }}>
    <div className="mini-label" style={{ marginBottom: 8 }}>{title}</div>
    {items.length ? <div style={{ display: 'grid', gap: 8 }}>
      {items.slice(0, 5).map((item, index) => <div key={`${item.url}-${index}`} style={{ fontSize: 12, lineHeight: 1.45 }}>
        <span className="results-pill" style={{ marginRight: 7 }}>{item.tag ?? title.replace(/s$/, '')}</span>
        <a href={item.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--ink)', textDecorationColor: 'var(--results-gold)' }}>{item.title}</a>
        <div style={{ color: 'var(--ink-mute)', fontSize: 10 }}>{item.published_date ? new Date(item.published_date).toLocaleDateString() : 'Date unavailable'} · {item.source}</div>
      </div>)}
    </div> : <p style={{ margin: 0, color: 'var(--ink-mute)', fontSize: 12 }}>{empty}</p>}
  </section>
}

function SignalExplorer({
  deals,
  analysisAsOf,
}: {
  deals: DealTapeItem[]
  analysisAsOf: string
}) {
  const [tab, setTab] = useState(0)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [visibleLanes, setVisibleLanes] = useState<Record<DealLane, boolean>>({
    'Strategic acquisition': true,
    'Growth investment': true,
    Other: true,
  })
  const [selected, setSelected] = useState<DealTapeItem | null>(null)
  const now = Date.parse(analysisAsOf)
  const currentCutoff = now - 90 * 24 * 60 * 60 * 1000
  const priorCutoff = now - 180 * 24 * 60 * 60 * 1000
  const normalizedDeals = deals
    .map((deal, index) => ({ ...deal, id: `${deal.url}-${index}`, tapeIndex: index, date: new Date(deal.published_date), lane: dealLane(deal.title) }))
    .filter(deal => !Number.isNaN(deal.date.getTime()))
    .sort((a, b) => a.date.getTime() - b.date.getTime())
  const laneCounts = Object.fromEntries(DEAL_LANES.map(({ name }) => [
    name,
    normalizedDeals.filter(deal => deal.lane === name).length,
  ])) as Record<DealLane, number>
  const activeDeals = normalizedDeals.filter(deal => visibleLanes[deal.lane])
  const tapeWidth = 680
  const tapeHeight = 246
  const tapePad = { left: 162, right: 20, top: 28, bottom: 34 }
  const plotWidth = tapeWidth - tapePad.left - tapePad.right
  const plotHeight = tapeHeight - tapePad.top - tapePad.bottom
  const rangeStart = new Date(now)
  rangeStart.setDate(rangeStart.getDate() - 365)
  rangeStart.setHours(0, 0, 0, 0)
  const xForDate = (date: Date) => tapePad.left + Math.max(0, Math.min(1,
    (date.getTime() - rangeStart.getTime()) / Math.max(1, now - rangeStart.getTime())
  )) * plotWidth
  const yForLane = (lane: DealLane) => tapePad.top
    + (DEAL_LANES.findIndex(item => item.name === lane) + 0.5) * (plotHeight / DEAL_LANES.length)
  const fullMonthStart = new Date(rangeStart.getFullYear(), rangeStart.getMonth() + 1, 1)
  const monthTicks: Date[] = []
  for (const tick = fullMonthStart; tick.getTime() < now; tick.setMonth(tick.getMonth() + 1)) {
    monthTicks.push(new Date(tick))
  }
  const rollingMix = DEAL_LANES.map(({ name, color }) => {
    const current = normalizedDeals.filter(deal => deal.lane === name && deal.date.getTime() >= currentCutoff).length
    const prior = normalizedDeals.filter(deal => deal.lane === name
      && deal.date.getTime() >= priorCutoff && deal.date.getTime() < currentCutoff).length
    return {
      name,
      color,
      current,
      prior,
      change: prior > 0 ? Math.round(((current - prior) / prior) * 100) : null,
      showCounts: current < 5 && prior < 5,
    }
  })
  const subThemeRules = [
    { label: 'Defence robotics', pattern: /robot|autonom|unmanned|drone/i, note: 'Robotics and autonomous systems' },
    { label: 'Precision manufacturing', pattern: /precision|components?|manufactur|aerospace parts/i, note: 'Specialist production and components' },
    { label: 'Cross-border platform', pattern: /cross.border|international|global platform|overseas/i, note: 'Cross-border expansion or platform building' },
    { label: 'Electronics & sensors', pattern: /sensor|electronics|radar|avionics|semiconductor/i, note: 'Electronics, sensing and avionics' },
  ]
  const subThemeNames = new Map<string, string[]>()
  normalizedDeals.forEach(deal => {
    const labels = deal.sub_themes?.length ? deal.sub_themes : subThemeRules.filter(rule => rule.pattern.test(deal.title)).map(rule => rule.label)
    labels.forEach(label => subThemeNames.set(label, [...(subThemeNames.get(label) ?? []), deal.title]))
  })
  const subThemes = Array.from(subThemeNames, ([label, titles]) => ({ label, items: titles }))
  const activeRoles = (role: 'buyer_name' | 'target_name' | 'investor') => {
    const grouped = new Map<string, { deal: DealTapeItem; dealIndex: number }[]>()
    deals.forEach((deal, dealIndex) => {
      const funding = /funding|raised|raises|series [a-f]|venture|investment round/i.test(deal.title)
      const name = role === 'buyer_name' ? deal.buyer_name
        : role === 'target_name' ? deal.target_name
          : funding ? deal.buyer_name : null
      if (!name?.trim()) return
      grouped.set(name.trim(), [...(grouped.get(name.trim()) ?? []), { deal, dealIndex }])
    })
    return Array.from(grouped.entries()).map(([name, items]) => ({
      name, count: items.length,
      latest: items.map(item => item.deal.published_date).sort().at(-1) ?? '',
      tapeIndex: items[0].dealIndex,
    })).sort((a, b) => b.count - a.count).slice(0, 5)
  }
  const activeParties = [
    { label: 'Acquirers', items: activeRoles('buyer_name') },
    { label: 'Targets', items: activeRoles('target_name') },
    { label: 'Investors', items: activeRoles('investor') },
  ].filter(group => group.items.length)
  const maxMix = Math.max(1, ...rollingMix.map(item => Math.max(item.current, item.prior)))
  return (
    <section className="results-card" style={{ overflow: 'hidden' }} aria-labelledby="signal-explorer-title">
      <div style={{ padding: '16px 18px 0' }}>
        <div className="mini-label" style={{ marginBottom: 4 }}>Explore the signal</div>
        <h3 id="signal-explorer-title" className="serif" style={{ fontSize: 19, margin: 0 }}>Where the deals sit</h3>
      </div>
      <div role="tablist" aria-label="Signal explorer views" style={{ display: 'flex', gap: 4, overflowX: 'auto', marginTop: 12, padding: '0 12px', borderBottom: '1px solid var(--line)' }}>
        {['Deal tape', 'Inside the theme'].map((label, index) => (
          <button key={label} id={`signal-tab-${index}`} type="button" role="tab" aria-selected={tab === index}
            aria-controls="signal-tab-panel" tabIndex={tab === index ? 0 : -1}
            ref={element => { tabRefs.current[index] = element }}
            onClick={() => setTab(index)}
            onKeyDown={event => {
              if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                event.preventDefault()
                const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + 2) % 2
                setTab(next)
                tabRefs.current[next]?.focus()
              }
            }}
            style={{ border: 0, borderBottom: tab === index ? '2px solid var(--results-gold)' : '2px solid transparent', background: tab === index ? 'var(--results-soft-gold)' : 'transparent', color: tab === index ? 'var(--results-midnight)' : 'var(--ink-soft)', font: '600 13px var(--font-sans, sans-serif)', padding: '10px 12px', marginBottom: -1, whiteSpace: 'nowrap', cursor: 'pointer' }}>
            {label}
          </button>
        ))}
      </div>
      <div id="signal-tab-panel" role="tabpanel" aria-labelledby={`signal-tab-${tab}`} style={{ padding: '14px 18px 18px' }}>
        {tab === 0 && (
          <>
            <p style={{ margin: '0 0 10px', fontSize: 12, lineHeight: 1.55, color: 'var(--ink-soft)' }}>
              Each dot is a tracked deal signal, positioned by publication date and grouped by headline type. Select a dot for its source and headline.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, marginBottom: 8 }} role="group" aria-label="Filter deal types">
              {DEAL_LANES.map(({ name, color }) => (
                <button key={name} type="button" aria-pressed={visibleLanes[name]}
                  onClick={() => setVisibleLanes(current => ({ ...current, [name]: !current[name] }))}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 7, border: `1px solid ${visibleLanes[name] ? color : 'var(--results-line)'}`, borderRadius: 999, background: visibleLanes[name] ? 'var(--results-surface)' : 'transparent', color: 'var(--ink)', padding: '7px 11px', minHeight: 36, fontSize: 11, opacity: visibleLanes[name] ? 1 : .62 }}>
                  <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: color }} />
                  {name} · {laneCounts[name]}
                </button>
              ))}
            </div>
            {normalizedDeals.length > 0 ? (
              <div style={{ overflowX: 'auto' }}>
                <svg viewBox={`0 0 ${tapeWidth} ${tapeHeight}`} role="img"
                  aria-label={`Deal tape showing ${normalizedDeals.length} tracked signals across the past year`}
                  style={{ display: 'block', width: '100%', minWidth: 480, height: 'auto' }}>
                  {DEAL_LANES.map(({ name }, index) => {
                    const laneHeight = plotHeight / DEAL_LANES.length
                    const y = tapePad.top + index * laneHeight
                    return (
                      <g key={name}>
                        {index === 1 && <rect x="0" y={y} width={tapeWidth} height={laneHeight} rx="6" fill="var(--accent-soft)" opacity=".55" />}
                        <text x="4" y={y + laneHeight / 2 + 4} fill="var(--ink-soft)" fontSize="10">{name}</text>
                      </g>
                    )
                  })}
                  {monthTicks.map(tick => (
                    <g key={tick.toISOString()}>
                      <line x1={xForDate(tick)} x2={xForDate(tick)} y1={tapePad.top} y2={tapeHeight - tapePad.bottom} stroke="var(--line)" strokeDasharray="3 4" />
                      <text x={xForDate(tick) + 3} y={tapeHeight - 8} fill="var(--ink-soft)" fontSize="10">{tick.toLocaleDateString('en-US', { month: 'short' })}</text>
                    </g>
                  ))}
                  {activeDeals.map((deal, index) => {
                    const lane = DEAL_LANES.find(item => item.name === deal.lane)!
                    const jitter = ((index % 5) - 2) * 4
                    const value = deal.value ?? deal.deal_value ?? null
                    const knownValues = activeDeals.map(item => item.value ?? item.deal_value ?? null).filter((item): item is number => item != null && item > 0)
                    const largestValue = Math.max(...knownValues, 0)
                    const radius = value != null && value > 0 && largestValue > 0 ? 4.5 + 2.5 * Math.sqrt(value / largestValue) : 4.5
                    return (
                      <circle id={`deal-tape-${deal.tapeIndex}`} key={deal.id} className={`results-deal-dot${index === activeDeals.length - 1 ? ' is-latest' : ''}`} cx={xForDate(deal.date)} cy={yForLane(deal.lane) + jitter} r={selected?.url === deal.url ? 7 : radius}
                        fill={lane.color} fillOpacity=".86" stroke="var(--card)" strokeWidth="1.5" role="button" tabIndex={0}
                        aria-label={`${deal.date.toLocaleDateString()}: ${deal.lane}. ${deal.title}`}
                        onMouseEnter={() => setSelected(deal)}
                        onFocus={() => setSelected(deal)}
                        onClick={() => setSelected(deal)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelected(deal) }
                        }}
                        style={{ cursor: 'pointer' }}>
                        <title>{`${deal.date.toLocaleDateString()} · ${deal.lane} · ${deal.title}`}</title>
                      </circle>
                    )
                  })}
                </svg>
              </div>
            ) : (
              <div style={{ padding: '24px 12px', color: 'var(--ink-mute)', fontSize: 13, textAlign: 'center' }}>No dated deal signals are available to plot.</div>
            )}
            <div className="results-deal-hover-card" aria-live="polite" style={{ minHeight: 50, marginTop: 8, padding: '10px 12px', borderRadius: 10, fontSize: 12, lineHeight: 1.5 }}>
              {selected ? (
                <>
                  <span className="mono" style={{ color: 'var(--ink-mute)', fontSize: 10 }}>{selected.published_date} · {selected.tag ?? dealLane(selected.title)}{selected.source ? ` · ${selected.source}` : ''}</span>
                  <div><a href={selected.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--ink)', textDecorationColor: 'var(--accent)' }}>{selected.title} ↗</a></div>
                </>
              ) : 'Hover over or select a dot to inspect a deal signal.'}
            </div>
          </>
        )}
        {tab === 1 && (
          <>
            <p style={{ margin: '0 0 12px', fontSize: 12, lineHeight: 1.55, color: 'var(--ink-soft)' }}>
              Tracked deal tags group related headlines. A single observation is labelled explicitly and does not imply a trend.
            </p>
            <div style={{ display: 'grid', gap: 10 }}>
              {subThemes.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 6 }} aria-label="Sub-themes in tracked headlines">
                {subThemes.map(theme => <span key={theme.label} style={{ border: '1px solid var(--results-line)', background: 'var(--results-surface)', borderRadius: 999, padding: '7px 10px', fontSize: 11 }}>
                  {theme.label} · {theme.items.length}{theme.items.length === 1 ? ' · Single deal' : ' deals'}
                </span>)}
              </div>}
              {rollingMix.map(({ name, color, current, prior, change, showCounts }) => (
                <div key={name} style={{ display: 'grid', gridTemplateColumns: 'minmax(100px, 145px) minmax(50px, 1fr) 26px 76px', alignItems: 'center', gap: 9, fontSize: 11 }}>
                  <span>{name}</span>
                  <div aria-label={`${current} signals in the last 90 days`} style={{ height: 9, background: 'var(--track)', borderRadius: 99, overflow: 'hidden' }}>
                    <div style={{ width: `${current / maxMix * 100}%`, height: '100%', background: color, borderRadius: 99 }} />
                  </div>
                  <span className="mono" style={{ textAlign: 'right' }}>{current}</span>
                  <span className="mono" style={{ textAlign: 'right', color: showCounts || change === null ? 'var(--ink-mute)' : change >= 0 ? 'var(--results-sage)' : 'var(--results-gold)' }}>
                    {showCounts ? `${current}, ${prior} prior` : change === null ? `${prior} prior` : `${change >= 0 ? '+' : ''}${change}%`}
                  </span>
                </div>
              ))}
            </div>
            {normalizedDeals.length === 0 && (
              <p style={{ margin: '12px 0 0', fontSize: 12, color: 'var(--ink-mute)' }}>No dated deal signals are available to classify.</p>
            )}
          </>
        )}
      </div>
      {activeParties.length > 0 && <div className="results-card" style={{ margin: '0 18px 18px', padding: '14px 16px' }}>
        <div className="mini-label" style={{ marginBottom: 8 }}>Who&apos;s active</div>
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(activeParties.length, 3)}, minmax(0, 1fr))`, gap: 12 }}>
          {activeParties.map(group => <div key={group.label}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 5 }}>{group.label}</div>
            {group.items.map(item => <div key={item.name} style={{ fontSize: 11, lineHeight: 1.5, marginBottom: 4 }}>
              <a href={`#deal-tape-${item.tapeIndex}`} style={{ color: 'var(--ink)', textDecorationColor: 'var(--results-gold)' }}>{item.name}</a> · {item.count} deal{item.count === 1 ? '' : 's'} · {item.latest || 'date unavailable'}
            </div>)}
          </div>)}
        </div>
      </div>}
    </section>
  )
}

// ── Results Content ───────────────────────────────────────────────────────────

function ResultsContent() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const isMobile = useIsMobile()
  const { user } = useAuth()
  const thesis = searchParams.get('thesis') ?? ''
  const [data, setData] = useState<Analysis | null>(null)
  const [benchmarks, setBenchmarks] = useState<MarketContextResult | null>(null)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [loadingStage, setLoadingStage] = useState(0)
  const [showLoadingScreen, setShowLoadingScreen] = useState(true)
  const [pinPressed, setPinPressed] = useState(false)
  const [pinned,     setPinned]     = useState(false)
  const [thesisLoading, setThesisLoading] = useState(false)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [hoveredSource, setHoveredSource] = useState<number | null>(null)
  const [sourceFlash, setSourceFlash] = useState<{ n: number; id: number } | null>(null)
  const [stickyHeaderVisible, setStickyHeaderVisible] = useState(false)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (loading) {
      if (loadingStage >= ANALYSIS_STAGES.length - 1) return
      const timer = window.setTimeout(() => setLoadingStage(current => Math.min(current + 1, ANALYSIS_STAGES.length - 1)), 1300 + Math.random() * 500)
      return () => window.clearTimeout(timer)
    }
    if (loadingStage < ANALYSIS_STAGES.length) {
      const timer = window.setTimeout(() => setLoadingStage(current => Math.min(current + 1, ANALYSIS_STAGES.length)), 150)
      return () => window.clearTimeout(timer)
    }
    const timer = window.setTimeout(() => setShowLoadingScreen(false), 400)
    return () => window.clearTimeout(timer)
  }, [loading, loadingStage])

  useEffect(() => {
    const hero = document.getElementById('results-hero')
    if (!hero || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(([entry]) => setStickyHeaderVisible(!entry.isIntersecting), { threshold: 0 })
    observer.observe(hero)
    return () => observer.disconnect()
  }, [data])

  useEffect(() => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('.results-page .fade-up'))
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
      nodes.forEach(node => node.classList.add('is-visible'))
      return
    }
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return
        entry.target.classList.add('is-visible')
        observer.unobserve(entry.target)
      })
    }, { threshold: 0.08, rootMargin: '0px 0px -20px 0px' })
    nodes.forEach((node, index) => {
      node.style.setProperty('--reveal-delay', `${(index % 5) * 60}ms`)
      observer.observe(node)
    })
    return () => observer.disconnect()
  }, [data])


  // Superscript click: open the card, scroll to the line and briefly highlight it (no animation for reduced motion).
  const openSource = (n: number) => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const wasOpen = sourcesOpen
    setSourcesOpen(true)
    if (flashTimer.current) clearTimeout(flashTimer.current)
    if (!reduce) {
      setSourceFlash({ n, id: Date.now() })
      flashTimer.current = setTimeout(() => setSourceFlash(null), 1600)
    }
    setTimeout(() => {
      document.getElementById(`thesis-source-${n}`)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })
    }, wasOpen || reduce ? 0 : 220)
  }

  useEffect(() => {
    if (!thesis) { router.push('/app'); return }
    let cancelled = false
    const postJson = (url: string, payload: unknown) =>
      fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(55_000) })

    const loadThesis = async (inputs: Record<string, unknown>) => {
      setThesisLoading(true)
      let text = ''
      let sources: ThesisSource[] = []
      try {
        // 13 s so the server's 9 s deadline (plus cache write) is never cut off by the browser.
        const r = await postThesisInputs(inputs, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(THESIS_REQUEST_TIMEOUT_MS) }))
        if (r.ok) {
          const j = decodeTextTree(await r.json())
          text = typeof j.thesis === 'string' ? j.thesis : ''
          sources = Array.isArray(j.thesis_sources) ? j.thesis_sources : []
        }
      } catch { /* use the deterministic two-section analysis */ }
      if (!text) {
        const fallback = buildDeterministicSectorAnalysis(inputs as Parameters<typeof buildDeterministicSectorAnalysis>[0], { providerUnavailable: true })
        text = fallback.thesis
        sources = fallback.thesis_sources
      }
      if (cancelled) return
      setData(prev => (prev ? { ...prev, narrative: { ...prev.narrative, fullAnalysis: text, fullAnalysisSources: sources } } : prev))
      setThesisLoading(false)
    }

    postJson('/api/analyse', { thesis })
      .then(async r => {
        const body = await r.json()
        if (!r.ok) throw new Error(typeof body.detail === 'string' ? body.detail : typeof body.error === 'string' ? body.error : `Analysis request failed (${r.status})`)
        return body
      })
      .then(d => {
        if (cancelled) return
        const analysis = decodeTextTree(d.analysis) as Analysis
        setData(analysis)
        const benchmarkQuery = analysis.query.raw_query || analysis.query.sector
        fetch(`/api/benchmarks?sector=${encodeURIComponent(analysis.query.sector)}&geo=${encodeURIComponent(analysis.query.geography)}&q=${encodeURIComponent(benchmarkQuery)}`, { signal: AbortSignal.timeout(45_000) })
          .then(r => r.ok ? r.json() : null).then(value => { if (!cancelled && value) setBenchmarks(value as MarketContextResult) }).catch(() => undefined)
        setLoading(false)
        void loadThesis(analysis.narrative.fullAnalysisInputs)
      })
      .catch(e => { if (cancelled) return; setError(e instanceof Error ? e.message : 'Unknown error'); setLoading(false) })
    return () => { cancelled = true }
  }, [thesis, router])

  const market = benchmarks ?? data?.market ?? null

  const handlePin = async () => {
    if (!data) return
    const note = {
      id: crypto.randomUUID(), text: thesis,
      state: signalDisplayState(data.classification.direction, data.counts.core90d, data.rules.MIN_CORE_DEALS_FOR_DIRECTIONAL)?.label ?? (data.classification.direction === 'Insufficient Data' ? 'INSUFFICIENT DATA'
        : data.classification.direction === 'Early signal (limited data)' ? 'EARLY SIGNAL'
          : data.classification.consensus.state),
      x: 20, y: 30,
      tilt: (Math.random() - 0.5) * 6,
      deals30: data.counts.core30d, deals90: data.counts.core90d, media: data.counts.mediaItems90d ?? 0,
    }
    if (user) {
      await supabase.from('user_pins').insert({ ...note, user_id: user.id })
    } else {
      try {
        const saved = JSON.parse(localStorage.getItem('premia-pad-notes') || '[]')
        const positioned = { ...note, x: 20 + (saved.length % 4) * 210, y: 30 + Math.floor(saved.length / 4) * 140 }
        localStorage.setItem('premia-pad-notes', JSON.stringify([...saved, positioned]))
      } catch {}
    }
    setPinned(true)
    setTimeout(() => setPinned(false), 2200)
  }

  const assessment = data?.classification.assessment
  const direction = data?.classification.direction
  const signalDisplay = data ? signalDisplayState(direction, data.counts.core90d, data.rules.MIN_CORE_DEALS_FOR_DIRECTIONAL) : null
  const displayState = signalDisplay?.key ?? (direction === 'Early signal (limited data)' ? 'EARLY SIGNAL (LIMITED DATA)'
    : direction === 'Insufficient Data' ? 'INSUFFICIENT DATA'
      : assessment?.showRawVerdict === false ? assessment.verdict : data?.classification.consensus.state)
  const meta = displayState ? (STATE_META[displayState] ?? STATE_META['QUIET']) : null
  const confColor = !assessment ? 'var(--results-slate)' : assessment.confidence >= 0.8 ? 'var(--results-sage)' : assessment.confidence >= 0.6 ? 'var(--results-gold)' : 'var(--results-slate)'
  const confLabel = assessment?.badge ?? ''
  const isLowConfidence = data?.classification.tier === 'insufficient'
  const isThinData = Boolean(data?.classification.lowDataMode)
  const confSub = assessment?.displayNote ?? (
    !data ? '' : assessment?.confidence && assessment.confidence >= 0.8
      ? 'Broad dataset with clear signal alignment.'
      : 'Moderate confidence based on source breadth, data volume, and clarity.'
  )
  const canShareAnalysis = assessment?.showRawVerdict !== false
  const dealTrackingSourceCount = data?.coverage.dealPublisherCount ?? 0
  const primerBackgroundSources = data?.context.sources ?? []
  const analysisBackgroundSources = (data?.narrative.fullAnalysisSources ?? []).filter(source => source.type !== 'deal_fact' && source.type !== 'headline_only')
  const backgroundAnalysisSourceCount = new Set(analysisBackgroundSources.map(source => source.url || `${source.source ?? ''}:${source.text}`)).size
  const backgroundSourceCount = new Set([
    ...primerBackgroundSources.map(source => source.url),
    ...analysisBackgroundSources.map(source => source.url || `${source.source ?? ''}:${source.text}`),
  ].filter(Boolean)).size
  const sourcePoolLine = `Deal-tracking sources: ${dealTrackingSourceCount} · Background sources: ${backgroundSourceCount} (primer ${primerBackgroundSources.length}, analysis ${backgroundAnalysisSourceCount})`
  const noTrackedDeals = Boolean(data && data.counts.core90d === 0 && data.counts.core12m === 0)
  const policyTimelineCount = data?.context?.timeline.filter(item => item.tier === 'Regional context' && ['Procurement', 'Indigenisation', 'Budget', 'FDI/Regulation', 'Exports'].includes(item.tag ?? '')).length ?? 0
  const policyItemsCount = Math.max(data?.deals.policy.length ?? 0, policyTimelineCount)
  const hasTrackedChartSignal = Boolean((data?.counts.core12m ?? 0) >= (data?.rules.MIN_DEALS_FOR_CHART ?? 3))
  const contextHasData = Boolean(data && (data.context.primer.some(section => section.claims.length > 0) || data.context.timeline.length > 0 || data.context.indicators.length > 0))
  const sectionStates = {
    chart: resultsSectionState({ loaded: Boolean(data), hasData: hasTrackedChartSignal }),
    dealTape: resultsSectionState({ loaded: Boolean(data), hasData: Boolean(data?.deals.tape.length) }),
    evidence: resultsSectionState({ loaded: Boolean(data), hasData: Boolean(data?.sources.evidence.length) }),
    context: resultsSectionState({ loaded: Boolean(data), hasData: contextHasData }),
    thresholds: resultsSectionState({ loaded: Boolean(data), hasData: Boolean(data?.thresholds) }),
  }
  const buyerSampleCount = data?.parties.buyerSampleCount ?? data?.counts.core90d ?? 0
  const showRawCounts = buyerSampleCount < 10
  const v = data?.metrics.velocityRatio ?? 1
  const pct = Math.round(Math.abs(v - 1) * 100)
  const velLabel = v >= 1.5 ? `↑ ${pct}% vs prior` : v <= 0.7 ? `↓ ${pct}% vs prior` : '→ flat'
  const displayVelLabel = data && data.counts.core90d < 10
    ? `${data.counts.core30d} of ${data.counts.core90d} in last 30d`
    : velLabel
  const gap = data?.metrics.signalGap ?? null
  const analysisDate = data?.metrics.analysisAsOf ? new Date(data.metrics.analysisAsOf) : null

  const thematicStageRow = (() => {
    if (!data || !meta) return null
    const STAGES = ['Directional', 'Exploratory', 'Emerging', 'Consensus', 'Crowded', 'Exhausted'] as const
    const activeIdx = isLowConfidence || !canShareAnalysis
      ? -1
      : STAGES.indexOf(data.classification.thematicStage.stage as typeof STAGES[number])
    const stageAccent = STAGE_ACCENTS[data.classification.thematicStage.stage] ?? meta.color
    if (isLowConfidence) {
      return null
    }
    return (
      <div className="results-stage" style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--results-line)' }}>
        <div className="mono" style={{ fontSize: 10, letterSpacing: '.14em', color: 'var(--ink-mute)', marginBottom: 12 }}>THEMATIC STAGE</div>
        <div className="results-stage-list" role="list" aria-label={`Thematic stage progression. ${activeIdx >= 0 ? `Current stage: ${data.classification.thematicStage.stage}.` : 'No stage assigned.'}`} style={{ '--stage-accent': stageAccent, position: 'relative', display: 'flex', alignItems: 'flex-start' } as CSSProperties}>
          <div aria-hidden="true" style={{ position: 'absolute', top: 7, left: '6%', right: '6%', height: 2, background: 'var(--results-line)' }} />
          {STAGES.map((stage, i) => {
            const isActive = i === activeIdx
            return (
              <div key={stage} className="results-stage-step" role="listitem" aria-current={isActive ? 'step' : undefined} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, position: 'relative', zIndex: 1 }}>
                <div className={`results-stage-node${isActive ? ' is-active' : ''}`} />
                <span style={{
                  fontSize: isMobile ? 9 : 10.5,
                  color: isActive ? 'var(--results-ink)' : 'var(--ink-mute)',
                  fontWeight: isActive ? 700 : 400,
                  fontFamily: "var(--font-sans, 'Instrument Sans', sans-serif)",
                  textAlign: 'center',
                  lineHeight: 1.2,
                  letterSpacing: isActive ? '.01em' : 0,
                }}>{stage}</span>
              </div>
            )
          })}
        </div>
        <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--ink-mute)', lineHeight: 1.55, fontStyle: 'italic' }}>
          {isLowConfidence ? 'Not enough tracked data to place this thesis.' : data.classification.thematicStage.meaning}
        </p>
      </div>
    )
  })()

  return (
    <div className="results-page results-page--dossier" style={{ minHeight: '100vh' }}>
      {/* Print-safe pagination: keep each card whole instead of letting the
          browser's print/PDF engine slice text off mid-word at a page edge. */}
      <style jsx global>{`
        @media print {
          .paper, section {
            break-inside: avoid;
            page-break-inside: avoid;
          }
          a {
            text-decoration: none;
          }
          .sources-body { grid-template-rows: 1fr !important; }
          .sources-inner { visibility: visible !important; }
          .sources-chevron { display: none; }
        }
        .sources-body { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 200ms ease; }
        .sources-body.is-open { grid-template-rows: 1fr; }
        .sources-inner { overflow: hidden; min-height: 0; visibility: hidden; transition: visibility 0s linear 200ms; }
        .sources-body.is-open .sources-inner { visibility: visible; transition-delay: 0s; }
        .sources-chevron { transition: transform 200ms ease; }
        .sources-toggle[aria-expanded='true'] .sources-chevron { transform: rotate(180deg); }
        .sources-toggle:focus-visible, .source-line:focus-visible { outline: 2px solid var(--results-midnight); outline-offset: 2px; }
        .source-line:hover { background: color-mix(in srgb, var(--results-line) 40%, transparent); }
        @keyframes source-flash { from { background: color-mix(in srgb, var(--terra) 22%, transparent); } to { background: transparent; } }
        .source-flash { animation: source-flash 1.5s ease-out; }
        @media (prefers-reduced-motion: reduce) {
          .sources-body, .sources-inner, .sources-chevron { transition: none; }
          .source-flash { animation: none; }
        }
      `}</style>
      {showLoadingScreen && <AnalysisLoadingScreen sector={thesis} stage={loadingStage} leaving={!loading} onCancel={() => router.push('/app')} />}
      {/* Top nav */}
      <header className="results-header">
        <div className="results-header-leading">
          <button className="results-back-link" onClick={() => router.push('/app')}>
            <span aria-hidden="true">←</span> Back to search
          </button>
          <span className="results-header-divider" aria-hidden="true">|</span>
          <div className="results-header-query">
            <span className="serif">{thesis}</span>
            {data && meta && <span className="results-header-status">{meta.label}</span>}
          </div>
        </div>
        {data && (
          <div className="results-header-actions">
            <a href="#data-basis" className="results-header-source-link">Data basis &amp; sources</a>
            <button type="button" className="results-header-print" onClick={() => window.print()}>Print briefing</button>
            <button
              className="results-pin-button"
              onClick={handlePin}
              onPointerDown={() => setPinPressed(true)}
              onPointerUp={() => setPinPressed(false)}
              onPointerLeave={() => setPinPressed(false)}
              style={{
                appearance: 'none',
                '--pin-background': pinPressed ? 'var(--results-lime-pressed)' : 'var(--results-lime)',
                color: 'var(--ink)',
                fontFamily: "var(--font-sans, 'Instrument Sans', sans-serif)",
                fontSize: 13,
                fontWeight: 700,
                padding: '7px 16px',
                borderRadius: 999,
                cursor: 'pointer',
              } as CSSProperties}>
              {pinned ? 'Pinned to Pad' : 'Pin to Pad'}
            </button>
          </div>
        )}
      </header>
      {stickyHeaderVisible && data && meta && (
        <div className="results-sticky-header">
          <span className="results-sticky-sector">{thesis}</span>
          <span className="results-sticky-classification" style={{ '--classification-accent': meta.color } as CSSProperties}>{meta.label}</span>
          <button type="button" onClick={() => window.print()}>Print briefing</button>
        </div>
      )}

      <div className="results-wrap">
        {data && meta && (
          <section className="results-print-brief" aria-label="Printable Premia briefing">
            <div className="results-print-cover">
              <div className="results-print-brand">Premia<span>·</span></div>
              <div className="results-print-kicker">SECTOR INTELLIGENCE · MARKET BRIEF</div>
              <h1>{thesis}</h1>
              <div className="results-print-classification">{meta.label}</div>
              <p className="results-print-meta">{analysisDate && Number.isFinite(analysisDate.getTime()) ? analysisDate.toLocaleDateString() : 'Date unavailable'}</p>
            </div>
            <p className="results-print-meta">{meta.label} · {pluralize(data.counts.core90d ?? data.counts.core90d, 'tracked deal')} · {pluralize(data.counts.mediaItems90d ?? 0, 'media item')} · past 90 days</p>
            <h2>Directional read</h2>
            <p>{data.narrative.premiaRead}</p>
            <h2>Evidence at a glance</h2>
            <p>{data.coverage.dealPublisherCount ?? 0} deal publishers and {data.coverage.mediaPublisherCount ?? 0} media publishers. Treat observed items as a partial view of the market.</p>
            {(data.narrative.threeThings ?? []).slice(0, 3).map((item, index) => <p key={index}>• {item}</p>)}
            <h2>Recent reported deal signals</h2>
            {(data.deals.tape ?? []).slice(0, 4).map((deal, index) => <p key={index}><strong>{deal.title}</strong> — {deal.source}, {deal.published_date}</p>)}
            <footer>Generated {analysisDate && Number.isFinite(analysisDate.getTime()) ? analysisDate.toLocaleDateString() : 'today'} · Premia</footer>
          </section>
        )}

        <div className="results-page-context">
          {loading ? (
            <span className="shimmer" aria-hidden="true" style={{ display: 'block', width: 230, height: 12, borderRadius: 8 }} />
          ) : data ? (
            <div className="fade-up">
              <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-mute)' }}>
                {noTrackedDeals ? 'No qualifying tracked deals in this window' : `${data.classification.scopeLabel ?? `Based on ${pluralize(data.counts.core90d, 'tracked deal')} and ${pluralize(data.counts.mediaItems90d ?? 0, 'media mention')} over 90 days`} · ${sourcePoolLine}`}
              </p>
              <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--ink-mute)' }}>Classified on the last 90 days; chart shows 12 months for context.</p>
              <details className="results-data-receipt">
                <summary>Data basis and sources</summary>
                <div className="results-data-receipt-body">
                  <p>Observed items captured for this thesis; counts do not represent the full market. Classified on the last 90 days; chart shows 12 months for context.</p>
                  <div className="results-data-receipt-stats">
                    <span><strong>{data.counts.core90d ?? data.counts.core90d}</strong> {pluralize(data.counts.core90d ?? data.counts.core90d, 'deal record').replace(/^\d+\s/, '')}</span>
                    <span><strong>{data.counts.mediaItems90d ?? 0}</strong> {pluralize(data.counts.mediaItems90d ?? 0, 'media item').replace(/^\d+\s/, '')}</span>
                    <span><strong>{data.coverage.dealPublisherCount ?? 0}</strong> deal publishers</span>
                    <span><strong>{data.coverage.mediaPublisherCount ?? 0}</strong> media publishers</span>
                    {analysisDate && Number.isFinite(analysisDate.getTime()) && (
                      <span>Analysis generated {analysisDate.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
                    )}
                  </div>
                  {data.metrics.expansionDescription && <p className="results-data-receipt-note">Search widened: {data.metrics.expansionDescription}</p>}
                  <div className="results-data-source-groups">
                    <div>
                      <strong>Deal-tracking sources ({dealTrackingSourceCount})</strong>
                      <span>{(data.coverage.dealSourceNames ?? []).join(', ') || 'No deal publisher labels captured'}</span>
                    </div>
                    <div>
                      <strong>Background sources (primer {primerBackgroundSources.length})</strong>
                      <span>{primerBackgroundSources.map(source => source.source).filter(Boolean).join(', ') || 'No primer sources captured'}</span>
                    </div>
                    <div>
                      <strong>Background sources (analysis {backgroundAnalysisSourceCount})</strong>
                      <span>{analysisBackgroundSources.map(source => source.source).filter(Boolean).join(', ') || 'No analysis sources captured'}</span>
                    </div>
                    <div>
                      <strong>Media sources</strong>
                      <span>{(data.coverage.mediaSourceNames ?? []).join(', ') || 'No media publisher labels captured'}</span>
                    </div>
                  </div>
                </div>
              </details>
            </div>
          ) : null}
        </div>

        {/* Error state */}
        {error && (
          <div style={{ background: 'var(--results-soft-coral)', border: '1px solid var(--results-terra)', borderRadius: 14, padding: '1.5rem', marginBottom: '1.5rem' }}>
            <p style={{ color: 'var(--results-terra)', margin: 0 }}>Analysis failed: {error}</p>
          </div>
        )}

        {/* Content — skeleton immediately, sections fill in progressively */}
        {!error && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

            {/* VERDICT + STATS */}
            {data && meta ? (
              <div className="fade-up">
                <section id="results-hero" className="results-card results-verdict" style={{ '--stage': meta.color, '--stage-bg': meta.bg, '--stage-border': `color-mix(in srgb, ${meta.color} 55%, transparent)`, overflow: 'hidden' } as CSSProperties}>
                  <div className="results-verdict-main">
                    <div className="results-verdict-kicker">
                      <span>Signal classification</span>
                      <span>Sector: {data.query.sector}</span>
                      <span>Geography: {data.query.geography}</span>
                    </div>
                    <h2 className="serif results-hero-title" style={{ fontSize: isMobile ? 30 : 42 }}>{meta.label}</h2>
                    {displayState === 'LIMITED COVERAGE' ? <div className="results-hero-description">
                      <p style={{ margin: 0 }}>Premia&apos;s tracked sources captured few qualifying deals for {data.query.sector} in {data.query.geography}. The sector context below does not depend on deals.</p>
                    </div> : displayState === 'TOO EARLY TO CALL' ? <div className="results-hero-description">
                      <p style={{ margin: 0 }}>Premia&apos;s tracked sources captured {data.counts.core90d} qualifying {pluralize(data.counts.core90d, 'deal')} for {data.query.sector} in {data.query.geography}, below the directional threshold. The sector context below does not depend on deals.</p>
                    </div> : isThinData ? (() => {
                      return <div className="results-hero-description">
                        <p style={{ margin: 0 }}>{data.query.sector} in {data.query.geography}. Deal tracking is thin; the sector context below does not depend on deals.</p>
                      </div>
                    })() : <p className="results-hero-description">{displayState === 'ESTABLISHED' && (data?.classification.tier === 'limited' || data?.classification.tier === 'insufficient') ? 'Activity is limited in our tracked sources, so this classification rests on a thin sample. Opportunity is in differentiation, not discovery.' : meta.blurb}</p>}
                    <div className="results-premia-read-integrated">
                      <span className="mono">Premia read</span>
                      <p>{data.narrative.premiaRead}</p>
                      {isThinData && (() => {
                        const size = market?.market_size
                        const cagr = market?.cagr
                        const sizeValue = size?.value == null ? null : size.value >= 1000 ? `$${(size.value / 1000).toFixed(1)}T` : `$${size.value.toFixed(1)}bn`
                        const contextItems = [
                          sizeValue && size?.publication_date ? `Market-size projection: ${sizeValue} for ${size.geography_scope ?? data.query.geography}, ${size.year ?? 'period not stated'}; ${size.source_name ?? 'source'} published ${size.publication_date}.` : null,
                          cagr?.value != null && cagr.publication_date ? `Growth projection: ${cagr.value.toFixed(1)}% CAGR for ${cagr.geography_scope ?? data.query.geography}, ${cagr.period ?? 'period not stated'}; ${cagr.source_name ?? 'source'} published ${cagr.publication_date}.` : null,
                        ].filter(Boolean)
                        return contextItems.length ? <small><strong>Context:</strong> {contextItems.join(' ')}</small> : null
                      })()}
                    </div>
                  </div>
                  <div className="results-verdict-evidence">
                    <div className="results-verdict-evidence-heading">
                      <span>Evidence strength</span>
                      <span className="results-evidence-chip" style={{ borderColor: meta.color }}>{confLabel.toUpperCase()}</span>
                    </div>
                    <div className="results-deal-meter" aria-label={`Deal evidence: ${data.counts.core90d} of ${data.rules.MIN_CORE_DEALS_FOR_DIRECTIONAL} deals needed`}><span>{[0,1,2,3].map(i => <i key={i} className={i < Math.min(4, data.counts.core90d) ? 'is-filled' : ''} />)}</span><small>{data.counts.core90d} of {data.rules.MIN_CORE_DEALS_FOR_DIRECTIONAL} deals needed</small></div>
                    <div className="results-banner-actions"><button type="button" onClick={() => router.push('/app')}>Widen source set</button><button type="button" className="is-secondary">Set alert for new deals</button></div>
                    {!canShareAnalysis && (
                      <div style={{ marginTop: 6, fontSize: 11, color: 'var(--ink-mute)', fontStyle: 'italic' }}>Coverage-limited; no stage assigned.</div>
                    )}
                  </div>
                </section>
                {data.note && <div role="status" className="results-card" style={{ marginTop: 10, padding: '10px 14px', fontSize: 12, lineHeight: 1.5, color: 'var(--ink-soft)', borderLeft: '3px solid var(--results-gold)' }}>
                  {data.note}
                </div>}
                <div id="data-basis" className="results-metrics results-metrics--dossier results-card" style={{ padding: 0, overflow: 'hidden' }}>
                  {[
                    { label: 'Deals · 30d', value: data.counts.core30d, sub: displayVelLabel, color: 'var(--results-terra)' },
                    { label: 'Deals · 90d', value: data.counts.core90d, sub: 'transactions tracked', color: 'var(--results-terra)' },
                    { label: 'Media · 90d', value: data.counts.mediaItems90d ?? 0, sub: 'tracked mentions', color: 'var(--results-lavender)' },
                    { label: 'Deal-tracking sources', value: dealTrackingSourceCount, sub: 'distinct deal publishers', color: 'var(--results-sage)' },
                    { label: 'Signal gap', value: gap == null ? '—' : gap > 0 ? `+${gap}` : String(gap), sub: gap == null ? 'insufficient sample' : gap >= 0 ? 'deals ahead of media' : 'media ahead of deals', color: gap == null ? 'var(--results-muted)' : gap >= 0 ? 'var(--results-midnight)' : 'var(--results-terra)' },
                  ].map((t, i) => (
                    <div key={i} className="results-metric" style={{ padding: isMobile ? '12px 14px' : '14px 18px', '--metric-color': t.color } as CSSProperties}>
                      <div className="label">{t.label}</div>
                      <div className={`num${t.value === '—' ? ' is-missing' : ''}`} style={{ fontSize: isMobile ? 28 : 36, lineHeight: 1.05, marginTop: 4 }}>
                        {typeof t.value === 'number'
                          ? <AnimatedCount value={t.value} />
                          : <span title={t.value === '—' ? 'Unavailable because the current sample is too small to calculate the signal gap.' : undefined}>{t.value}</span>}
                      </div>
                      <div style={{ fontSize: 11, marginTop: 2, color: 'var(--ink-mute)' }}>{t.sub}</div>
                    </div>
                  ))}
                </div>
                {isThinData && !noTrackedDeals && <div className="results-card results-coverage-notes" style={{ padding: '10px 14px', fontSize: 11, lineHeight: 1.55, color: 'var(--ink-soft)', marginTop: 8 }}>
                  <strong>Coverage notes:</strong> {sourcePoolLine}. Tracked coverage in the last 90 days: {pluralize(data.counts.core90d ?? data.counts.core90d, 'deal')} · {pluralize(data.counts.mediaItems90d ?? 0, 'media item')} · {pluralize(data.deals.filings?.length ?? 0, 'filing')} · {pluralize(policyItemsCount, 'policy item')} · {pluralize(data.deals.startupTrackers?.length ?? 0, 'startup tracker item')}. Counts do not represent total market activity.
                </div>}
                <section className="results-market-section">
                  <div className="results-section-heading">
                    <div>
                      <div className="mono">Market &amp; Sector Context</div>
                      <h2>Sector benchmarks &amp; landscape</h2>
                      <p>Context is sourced independently of deal volume for {data.query.sector} in {data.query.geography}. Global valuation multiples are labeled explicitly.</p>
                    </div>
                    <div className="results-confidence-legend"><span>Sourced</span><span>Indicative</span><span>Model Estimate</span></div>
                  </div>
                  {market && <div className="fade-up"><MarketContextPanel data={market} isMobile={isMobile} fallbackGeography={data.query.geography} /></div>}
                  <SectorContextSection sector={data.query.sector} geography={data.query.geography} context={data.context} market={market} />
                </section>
                {isThinData && (data.context) && <div className="fade-up" data-state={sectionStates.context} style={{ display: 'grid', gap: 12, marginTop: 12 }}><SectorTimeline context={(data.context)!} /></div>}
                {data && !isThinData && <p style={{ margin: '10px 0 0', color: 'var(--ink-soft)', fontSize: 12 }}>
                  Deal direction · {data.counts.core30d === 0 && data.classification.direction === 'Accelerating' ? 'No 30-day deal activity' : data.classification.direction} · {data.classification.strength} evidence
                </p>}
                {thematicStageRow}
                <details className="results-card" aria-label="What would change this call" data-state={sectionStates.thresholds} style={{ padding: '14px 16px', marginTop: 10 }}>
                  <summary className="mini-label" style={{ cursor: 'pointer' }}>WHAT WOULD CHANGE THIS CALL</summary>
                  <div style={{ marginTop: 9 }}>
                  {[
                    { label: `Directional classification · ${data.rules.MIN_CORE_DEALS_FOR_DIRECTIONAL} deals in 90 days`, current: data.counts.core90d, target: data.rules.MIN_CORE_DEALS_FOR_DIRECTIONAL },
                    { label: 'Stronger stage · tracked deals', current: data.counts.core90d, target: data.thresholds?.MIN_DEALS_FOR_STAGE ?? 3 },
                    { label: 'Stronger stage · distinct deal publishers', current: data.coverage.dealPublisherCount ?? 0, target: data.thresholds?.MIN_SOURCES_FOR_STAGE ?? 2 },
                  ].map(item => <div key={item.label} style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr auto' : 'minmax(0, 1fr) auto', gap: 8, alignItems: 'center', marginTop: 7, fontSize: 11 }}>
                    <span>{item.label}</span>
                    <span className="mono">{Math.min(item.current, item.target)} of {item.target}</span>
                    <div aria-label={`${Math.min(item.current, item.target)} of ${item.target}`} style={{ gridColumn: '1 / -1', height: 6, background: 'var(--track)', borderRadius: 99, overflow: 'hidden' }}>
                      <div style={{ width: `${Math.min(100, item.current / item.target * 100)}%`, height: '100%', background: 'var(--results-gold)' }} />
                    </div>
                  </div>)}
                  {data.counts.core90d < data.rules.MIN_CORE_DEALS_FOR_DIRECTIONAL && <p style={{ margin: '10px 0 0', fontSize: 11, lineHeight: 1.5, color: 'var(--ink-mute)' }}>Directional threshold not met: {data.counts.core90d} of {data.rules.MIN_CORE_DEALS_FOR_DIRECTIONAL} core deals in 90 days.</p>}
                  </div>
                </details>
                {data.metrics.windowDisagreement && (
                  <p style={{ margin: '10px 0 0', padding: '9px 12px', borderLeft: '2px solid var(--results-gold)', background: 'var(--results-soft-gold)', color: 'var(--ink-soft)', fontSize: 12, lineHeight: 1.5 }}>
                    {data.metrics.windowDisagreement}
                  </p>
                )}
                {!isLowConfidence && (
                  <p style={{ marginTop: 14, fontSize: 13, color: 'var(--ink-soft)', lineHeight: 1.6, opacity: .8, margin: '14px 0 0' }}>
                    {data.classification.consensus.explanation}
                  </p>
                )}
              </div>
            ) : loading ? (
              <SkeletonVerdict isMobile={isMobile} />
            ) : null}

            {/* CHART + CONFIDENCE */}
            {data ? (
              <div className="fade-up">
                <section style={{ display: 'grid', gridTemplateColumns: isMobile || isThinData ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) 280px', gap: 16, alignItems: 'start' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
                    {hasTrackedChartSignal && <div className="results-card results-chart-card" style={{ padding: '16px 18px 14px' }}>
                      <div className="mini-label" style={{ marginBottom: 4, letterSpacing: '.14em' }}>Deal signals</div>
                      <div className="serif" style={{ fontSize: 18, marginBottom: 10 }}>Past 12 Months</div>
                      <ActivityChartStats data={data.deals.chart} total12m={data.counts.core12m} />
                      <div aria-label="Chart legend" style={{ display: 'flex', flexWrap: 'wrap', gap: 7, margin: '10px 0 4px' }}>
                        {[
                          { label: 'Monthly deal signals', color: 'var(--results-terra)', kind: 'line' },
                          { label: 'Trailing 3-month average', color: 'var(--results-gold)', kind: 'dotted' },
                          { label: 'Partial-month point', color: 'var(--results-terra)', kind: 'point' },
                        ].map(({ label, color, kind }) => (
                          <span key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, border: '1px solid var(--line)', borderRadius: 999, padding: '4px 9px', fontSize: 10, color: 'var(--ink-soft)' }}>
                            <span aria-hidden="true" style={kind === 'point'
                              ? { display: 'inline-block', width: 9, height: 9, border: `1.5px dotted ${color}`, borderRadius: '50%' }
                              : { display: 'inline-block', width: 20, height: 0, borderTop: `${kind === 'dotted' ? '2px dotted' : '2.5px solid'} ${color}` }} />
                            {label}
                          </span>
                        ))}
                      </div>
                      <p style={{ fontSize: 11, lineHeight: 1.5, color: 'var(--ink-mute)', margin: '2px 0 0' }}>
                        The dotted line smooths short-term spikes. Hollow endpoint dots are partial months and are excluded from the average.
                      </p>
                      <MiniLineChart data={data.deals.chart} deals={data.deals.tape} />
                      <p style={{ fontSize: 11, color: 'var(--ink-mute)', marginTop: 6, marginBottom: 0 }}>
                        Hover, focus a chart point, or use the arrow keys to inspect each month. Data from {dealTrackingSourceCount} deal-tracking {dealTrackingSourceCount === 1 ? 'source' : 'sources'}.
                      </p>
                    </div>}
                    {!noTrackedDeals && sectionStates.chart === 'insufficient' && <div className="results-card" style={{ padding: '14px 16px', color: 'var(--ink-soft)', fontSize: 12, lineHeight: 1.55 }}>
                      The deal chart is withheld because the 12-month sample has {pluralize(data.counts.core12m, 'tracked deal')}; {data.rules.MIN_DEALS_FOR_CHART} are needed to chart a pattern. Individual tracked deals remain available below when present.
                    </div>}
                    {data.deals.tape.length > 0 && <SignalExplorer
                      deals={data.deals.tape}
                      analysisAsOf={data.metrics.analysisAsOf}
                    />}
                    {!noTrackedDeals && sectionStates.dealTape === 'insufficient' && <div className="results-card" style={{ padding: '14px 16px', color: 'var(--ink-mute)', fontSize: 12, lineHeight: 1.55 }}>Deal tape unavailable: no dated tracked deals passed the scope and relevance checks.</div>}
                    {data.query.geography === 'India' && (data.deals.filings?.length ?? 0) > 0 && <>
                      <ResearchLanePanel title="EXCHANGE FILINGS · LAST 90 DAYS" items={data.deals.filings ?? []} />
                    </>}
                    {data.query.geography === 'India' && (data.deals.startupTrackers?.length ?? 0) > 0 && <>
                      <ResearchLanePanel title="STARTUP FUNDING TRACKERS · LAST 90 DAYS" items={data.deals.startupTrackers ?? []} />
                    </>}
                  </div>
                  {!isThinData && <div className="results-card results-coverage" style={{ padding: '16px 18px 14px' }}>
                    <div className="mono" style={{ fontSize: 10, letterSpacing: '.18em', color: 'var(--ink-mute)', marginBottom: 6 }}>SIGNAL COVERAGE</div>
                    <div className="serif" style={{ fontSize: 20, color: confColor, lineHeight: 1, marginBottom: 6 }}>{confLabel}</div>
                    <p style={{ fontSize: 12, color: 'var(--ink-mute)', lineHeight: 1.5, marginBottom: 12 }}>{confSub}</p>
                    <p className="results-coverage-note">{data.classification.tier === 'sufficient'
                      ? 'A broader tracked sample supports a more useful directional read.'
                      : data.classification.tier === 'limited'
                        ? 'Treat this as an early directional read from a limited sample.'
                        : 'Fewer than two tracked deals were found; there is not enough evidence for a directional deal signal.'}</p>
                    <dl className="results-coverage-facts">
                      <div><dt>Deal records · 90d</dt><dd>{data.counts.core90d}</dd></div>
                      <div><dt>Media items · 90d</dt><dd>{data.counts.mediaItems90d ?? 0}</dd></div>
                      <div><dt>Deal publishers</dt><dd>{data.coverage.dealPublisherCount ?? 0}</dd></div>
                      <div><dt>Media publishers</dt><dd>{data.coverage.mediaPublisherCount ?? 0}</dd></div>
                    </dl>
                    <div className="results-coverage-facts" aria-label="Source lanes" style={{ marginTop: 9 }}>
                      {Object.entries({ Deals: data.coverage.lanes.deals ?? 0, Media: data.coverage.lanes.media ?? 0, Filings: data.coverage.lanes.filings ?? 0, Policy: data.coverage.lanes.policy ?? 0, 'Startup trackers': data.coverage.lanes.startupTrackers ?? 0 }).filter(([, count]) => count > 0).map(([lane, count]) => <div key={lane}><dt>{lane}</dt><dd>{count} source{count === 1 ? '' : 's'}</dd></div>)}
                    </div>
                    {/* Narrative velocity */}
                    {(() => {
                      const nv = data.metrics.narrativeVelocity
                      const nvColor = nv.label === 'Accelerating' ? 'var(--results-sage)' : nv.label === 'Steady' ? 'var(--results-midnight)' : nv.label === 'Peaked' ? 'var(--results-terra)' : 'var(--results-slate)'
                      return (
                        <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--results-line)' }}>
                          <div className="mono" style={{ fontSize: 10, letterSpacing: '.14em', color: 'var(--ink-mute)', marginBottom: 5 }}>NARRATIVE VELOCITY</div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
                            <span className="serif" style={{ fontSize: 20, color: nvColor, lineHeight: 1 }}>{nv.label}</span>
                            {nv.ratio > 0 && (
                              <span className="mono" style={{ fontSize: 10, color: nvColor, background: 'var(--results-surface)', padding: '2px 7px', borderRadius: 999, border: `1px solid color-mix(in srgb, ${nvColor} 26%, transparent)` }}>
                                {nv.ratio.toFixed(1)}×
                              </span>
                            )}
                          </div>
                          <p style={{ margin: 0, fontSize: 11, color: 'var(--ink-mute)', lineHeight: 1.55 }}>{nv.description}</p>
                        </div>
                      )
                    })()}
                    {/* Buyer composition */}
                    {data.parties.buyerComposition && (
                      <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--results-line)' }}>
                        <div className="mono" style={{ fontSize: 10, letterSpacing: '.14em', color: 'var(--ink-mute)', marginBottom: 5 }}>WHO IS BUYING?</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {Object.entries(data.parties.buyerComposition).map(([k, v]) => (
                            <div key={k} style={{ display: 'grid', gridTemplateColumns: 'minmax(90px, 1fr) minmax(48px, 1fr) auto', alignItems: 'center', gap: 9, minHeight: 22 }}>
                              <div style={{ fontSize: 12, color: 'var(--ink-soft)', overflowWrap: 'anywhere' }}>{k}</div>
                              <div role="img" aria-label={`${k}: ${data.parties.buyerCounts?.[k] ?? 0} of ${buyerSampleCount} observed deals`} style={{ height: 8, background: 'rgba(36,35,31,.12)', borderRadius: 6, overflow: 'hidden' }}>
                                <div style={{ width: `${v}%`, height: '100%', background: k === 'Strategic' ? 'var(--results-sage)' : k === 'Private Equity' ? 'var(--results-midnight)' : k === 'VC' ? 'var(--results-lavender)' : 'var(--results-slate)' }} />
                              </div>
                              <div style={{ minWidth: showRawCounts ? 72 : 44, textAlign: 'right', fontFamily: 'var(--font-mono, monospace)', color: 'var(--ink)', fontSize: 10 }}>
                                {showRawCounts ? `${data.parties.buyerCounts?.[k] ?? 0} of ${buyerSampleCount}` : `${v}%`}
                              </div>
                            </div>
                          ))}
                        </div>
                        {(data.parties.buyerNames?.length ?? 0) > 0 && <p style={{ margin: '8px 0 0', fontSize: 11, color: 'var(--ink-soft)' }}>Named investors/acquirers in the tracked set: {data.parties.buyerNames?.join(', ')}.</p>}
                        {(() => {
                          const entries = Object.entries(data.parties.buyerComposition || {})
                          const top = entries.sort((a, b) => b[1] - a[1])[0]
                          const otherPct = data.parties.buyerComposition?.['Undisclosed / unclassified'] ?? 0
                          if (top && showRawCounts) {
                            const count = data.parties.buyerCounts?.[top[0]] ?? 0
                            return <div style={{ marginTop: 6, fontSize: 12, color: 'var(--ink-mute)' }}>{top[0]} appears in {count} of {buyerSampleCount} observed signal(s). Too small for a percentage read.</div>
                          }
                          if (otherPct > 60) {
                            return <div style={{ marginTop: 6, fontSize: 12, color: 'var(--ink-mute)' }}>Most observed signals don&apos;t name a clear buyer type, so the buyer mix is inconclusive.</div>
                          }
                          if (top) return <div style={{ marginTop: 6, fontSize: 12, color: 'var(--ink-mute)' }}>{top[0]} account for {top[1]}% of 90-day signals, suggesting the dominant buyer behaviour.</div>
                          return null
                        })()}
                      </div>
                    )}
                  </div>}
                  {/* Why Premia Thinks This */}
                  {!isThinData && data.narrative.why && data.narrative.why.length > 0 && (
                    <div className="results-evidence-group" style={{ marginTop: 8, gridColumn: '1 / -1' }}>
                      <div className="mono" style={{ fontSize: 10, letterSpacing: '.12em', color: 'var(--results-lavender)', marginBottom: 9 }}>WHY PREMIA THINKS THIS</div>
                      <div className="results-evidence-grid" style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
                        {data.narrative.why.slice(0,5).map((b, i) => (
                          <div key={i} className="results-evidence-card" style={{ display: 'flex', gap: 9, alignItems: 'flex-start', background: 'var(--results-surface)', padding: '11px 12px', borderRadius: 10, border: '1px solid #E9D8CC', fontSize: 13, lineHeight: 1.45 }}>
                            <span aria-hidden="true" style={{ color: 'var(--results-sage)', fontWeight: 700 }}>✓</span>
                            <span>{b}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              </div>
            ) : sectionStates.chart === 'loading' && loading ? (
              <SkeletonChart isMobile={isMobile} />
            ) : null}

            {/* NARRATIVE */}
            {data ? (() => {
              const three = data.narrative.threeThings ?? []
              const analysis = normaliseThesisMarkdown(data.narrative.fullAnalysis ?? '').split('\n\n').filter(Boolean)
              return (
                <div className="fade-up" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  {three.length > 0 && (
                    <section className="results-card results-narrative-card results-three-things" style={{ padding: '16px 18px' }}>
                      <div className="mini-label" style={{ marginBottom: 8 }}>Three things that stand out</div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {three.map((t, i) => (
                          <div key={i} style={{ fontSize: 14, color: 'var(--ink)', fontWeight: 600 }}>• {t}</div>
                        ))}
                      </div>
                    </section>
                  )}
                  {analysis.length === 0 && thesisLoading && (
                    <section className="results-card results-narrative-card results-longform">
                      <div className="mini-label results-longform-kicker">SECTOR ANALYSIS</div>
                      <div className="mono" style={{ fontSize: 11, letterSpacing: '.14em', color: 'var(--ink-mute)' }}>WRITING THE ANALYSIS…</div>
                      <SkeletonNarrative />
                    </section>
                  )}
                  {analysis.length > 0 && (
                    <section className="results-card results-narrative-card results-longform">
                      <div className="mini-label results-longform-kicker">SECTOR ANALYSIS</div>
                      {data.narrative.fullAnalysis.includes('(est.)') && <p style={{ margin: '4px 0 12px', fontSize: 10, lineHeight: 1.45, color: 'var(--ink-mute)' }}>(est.) marks an approximate numeric estimate or a figure derived by Premia; it is not a reported source value.</p>}
                      <div
                        onMouseOver={event => {
                          const cite = (event.target as HTMLElement).closest<HTMLElement>('[data-cite]')
                          if (cite) setHoveredSource(Number(cite.dataset.cite))
                        }}
                        onMouseOut={event => {
                          const next = (event.relatedTarget as HTMLElement | null)?.closest<HTMLElement>('[data-cite]')
                          if (!next) setHoveredSource(null)
                        }}
                        onFocusCapture={event => {
                          const cite = (event.target as HTMLElement).closest<HTMLElement>('[data-cite]')
                          if (cite) setHoveredSource(Number(cite.dataset.cite))
                        }}
                        onBlurCapture={event => {
                          const next = (event.relatedTarget as HTMLElement | null)?.closest<HTMLElement>('[data-cite]')
                          if (!next) setHoveredSource(null)
                        }}
                        onClick={e => {
                          const cite = (e.target as HTMLElement).closest<HTMLElement>('[data-cite]')
                          if (!cite) return
                          e.preventDefault()
                          openSource(Number(cite.dataset.cite))
                        }}
                      >
                        {analysis.map((para, i) => (
                          <div key={i}>
                            {renderMarkdownParagraph(para, `analysis-${i}`, data.narrative.fullAnalysisSources ?? [])}
                          </div>
                        ))}
                        {(data.narrative.fullAnalysisSources ?? []).length > 0 && (
                          <SourcesCard
                            sources={data.narrative.fullAnalysisSources ?? []}
                            open={sourcesOpen}
                            onToggle={() => setSourcesOpen(o => !o)}
                            flash={sourceFlash}
                            hoveredSource={hoveredSource}
                          />
                        )}
                      </div>
                    </section>
                  )}
                </div>
              )
            })() : !data && loading ? (
              <SkeletonNarrative />
            ) : null}

            {/* EVIDENCE */}
            {data && !noTrackedDeals ? (
              <div className="fade-up">
                <section className="results-recent-evidence">
                  <div className="mono" style={{ fontSize: 10, letterSpacing: '.18em', color: 'var(--ink-mute)', marginBottom: 4 }}>WHAT&apos;S DRIVING THE SIGNAL</div>
                  <div className="results-subhead" style={{ marginBottom: 12 }}>Recent transactions &amp; mentions</div>
                  {data.sources.evidence.length === 0 ? (
                    <div data-state={sectionStates.evidence} style={{ padding: '20px 24px', background: 'var(--results-surface)', borderRadius: 12, border: '1px solid var(--results-line)' }}>
                      <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-soft)', fontWeight: 500 }}>No additional deal evidence was captured by the tracked sources for this analysis.</p>
                    </div>
                  ) : (
                    <div className="results-recent-list" data-state={sectionStates.evidence} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {data.sources.evidence.map((item, i) => (
                        <a key={i} className="results-evidence-item" href={item.url} target="_blank" rel="noopener noreferrer"
                          style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 14, alignItems: 'center', background: 'var(--results-surface)', border: '1px solid var(--results-line)', borderRadius: 12, padding: '12px 16px', textDecoration: 'none' }}>
                          <div style={{ minWidth: 0 }}>
                            {(() => {
                              const t = item.title.toLowerCase()
                              if (t.includes('series') || t.includes('raises') || t.includes('seed') || t.includes('growth')) return <div style={{ display: 'inline-block', padding: '4px 8px', background: 'var(--results-soft-blue)', color: 'var(--results-midnight)', borderRadius: 8, fontSize: 11, fontWeight: 600, marginBottom: 8 }}>Growth Investment</div>
                              if (t.includes('acquir') || t.includes('acquisition') || t.includes('acquired by')) return <div style={{ display: 'inline-block', padding: '4px 8px', background: 'var(--results-soft-sage)', color: 'var(--results-sage)', borderRadius: 8, fontSize: 11, fontWeight: 600, marginBottom: 8 }}>Strategic Acquisition</div>
                              if (t.includes('buyout') || t.includes('take private') || t.includes('private equity')) return <div style={{ display: 'inline-block', padding: '4px 8px', background: 'var(--results-soft-gold)', color: 'var(--results-gold)', borderRadius: 8, fontSize: 11, fontWeight: 600, marginBottom: 8 }}>PE Buyout</div>
                              if (t.includes('minority stake') || t.includes('minority')) return <div style={{ display: 'inline-block', padding: '4px 8px', background: 'var(--results-paper)', color: 'var(--results-muted)', borderRadius: 8, fontSize: 11, fontWeight: 600, marginBottom: 8 }}>Minority Stake</div>
                              return null
                            })()}
                            <div style={{ fontFamily: "var(--font-sans, 'Instrument Sans', sans-serif)", fontSize: 15, fontWeight: 500, color: 'var(--ink)', marginBottom: 5, lineHeight: 1.4 }}>{item.title}</div>
                            <div style={{ display: 'flex', gap: 14, fontSize: 11, color: 'var(--ink-mute)', alignItems: 'center' }}>
                              <span className="mono">{item.source}</span>
                              <span className="mono">{item.published_date}</span>
                              {item.isTranslated && <span className="mono" style={{ color: 'var(--results-gold)', letterSpacing: '.06em' }}>translated</span>}
                            </div>
                          </div>
                          <span aria-hidden="true" style={{ color: 'var(--results-midnight)', fontSize: 18, opacity: .8 }}>↗</span>
                        </a>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : !data && loading ? (
              <SkeletonEvidence />
            ) : null}

            {!isThinData && data?.context && <SectorPrimer context={data.context} />}

          </div>
        )}

        {!loading && (
          <>
            {canShareAnalysis && data?.narrative.scenarioTriggers && data.narrative.scenarioTriggers.length > 0 && (
              <div className="results-scenarios" style={{ marginTop: 28, maxWidth: 900, marginLeft: 'auto', marginRight: 'auto' }}>
                <div className="mono" style={{ fontSize: 10, color: 'var(--ink-mute)', marginBottom: 8 }}>WHAT COULD CHANGE THIS SIGNAL?</div>
                <div className="results-scenario-grid" style={{ display: 'grid', gap: 10 }}>
                  {data.narrative.scenarioTriggers.map((t, i) => (
                    <div key={i} className="results-scenario">
                      <div style={{ fontWeight: 700, lineHeight: 1.4 }}>{t.event}</div>
                      <div style={{ fontSize: 13, color: 'var(--ink-mute)', marginTop: 6, lineHeight: 1.55 }}>{t.likelyImpact}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div style={{ marginTop: 40, textAlign: 'center' }}>
            <button className="results-search" onClick={() => router.push('/app')}>
              {canShareAnalysis ? 'Search again' : 'Widen source set'}
            </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export default function ResultsPage() {
  return (
    <Suspense fallback={
      <div className="results-page" style={{ minHeight: '100vh' }}>
        <AnalysisLoadingScreen sector="Your sector" stage={0} />
      </div>
    }>
      <ResultsContent />
    </Suspense>
  )
}

