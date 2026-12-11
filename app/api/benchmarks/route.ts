import { NextRequest, NextResponse } from 'next/server'
import { getMarketContext } from '@/lib/queries/marketContext'

export const maxDuration = 45

export async function GET(req: NextRequest) {
  const sector = req.nextUrl.searchParams.get('sector')?.slice(0, 200)?.trim()
  const geography = req.nextUrl.searchParams.get('geo')?.slice(0, 100)?.trim()
  const query = req.nextUrl.searchParams.get('q')?.slice(0, 200)?.trim()
  if (!sector || !geography) return NextResponse.json({ error: 'sector and geo are required' }, { status: 400 })
  const result = await getMarketContext(sector, geography, query || sector).catch(() => null)
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
}
