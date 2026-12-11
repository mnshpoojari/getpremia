import { NextRequest, NextResponse } from 'next/server'
import { getCachedMarketContextDebug } from '@/lib/queries/marketContext'

export async function GET(req: NextRequest) {
  const token = process.env.BENCHMARK_DEBUG_TOKEN
  if (!token || req.headers.get('authorization') !== `Bearer ${token}`) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const sector = req.nextUrl.searchParams.get('sector')?.trim()
  const geo = req.nextUrl.searchParams.get('geo')?.trim()
  if (!sector || !geo) return NextResponse.json({ error: 'sector and geo are required' }, { status: 400 })
  const cached = await getCachedMarketContextDebug(sector, geo)
  if (!cached) return NextResponse.json({ error: 'No cached benchmark result' }, { status: 404 })
  return NextResponse.json(cached, { headers: { 'Cache-Control': 'no-store' } })
}
