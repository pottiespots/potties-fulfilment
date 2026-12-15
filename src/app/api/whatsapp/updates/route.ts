import { NextResponse } from 'next/server';
import { getUser } from '@/lib/auth';
import { waStamp } from '@/lib/whatsapp';

export const dynamic = 'force-dynamic';

// Tiny check the inbox polls every few seconds: has anything changed since I last looked?
export async function GET() {
  const u = await getUser();
  if (!u || u.role !== 'HQ') return new NextResponse('Not found', { status: 404 });
  return NextResponse.json(await waStamp());
}
