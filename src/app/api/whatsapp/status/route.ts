import { NextResponse } from 'next/server';
import { webhookLog } from '@/lib/whatsapp';

export const dynamic = 'force-dynamic';

// Public on purpose and content-free: when Meta last called the webhook and whether it was accepted.
export async function GET() {
  return NextResponse.json(await webhookLog(), { headers: { 'Cache-Control': 'no-store' } });
}
