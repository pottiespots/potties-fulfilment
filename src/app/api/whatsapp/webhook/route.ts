import { NextResponse } from 'next/server';
import { parseWebhook } from '@/lib/whatsapp-parse';
import { clean, ingest, logWebhook, verifyWaSignature } from '@/lib/whatsapp';

export const dynamic = 'force-dynamic';

// GET: Meta checks the webhook once when you save it (Callback URL + Verify token in the Meta app).
export async function GET(req: Request) {
  const u = new URL(req.url);
  const expected = clean(process.env.WHATSAPP_VERIFY_TOKEN);
  const ok = u.searchParams.get('hub.mode') === 'subscribe' && !!expected && (u.searchParams.get('hub.verify_token') ?? '').trim() === expected;
  return ok ? new NextResponse(u.searchParams.get('hub.challenge') ?? '', { status: 200 }) : new NextResponse('Forbidden', { status: 403 });
}

// POST: incoming WhatsApp messages and delivery receipts, signed with the Meta app secret.
export async function POST(req: Request) {
  const raw = await req.text();
  const sig = req.headers.get('x-hub-signature-256');
  if (!verifyWaSignature(raw, sig)) {
    const why = !sig ? 'rejected: no signature (not sent by Meta)'
      : !clean(process.env.WHATSAPP_APP_SECRET) ? 'rejected: WHATSAPP_APP_SECRET is not set'
      : 'rejected: signature does not match WHATSAPP_APP_SECRET (Netlify has a different app secret than Meta, or the site was not redeployed after changing it)';
    console.warn('[whatsapp webhook]', why);
    if (sig) await logWebhook(why, raw); // only log calls that claim to be from Meta
    return new NextResponse('Invalid signature', { status: 401 });
  }
  try {
    await ingest(parseWebhook(JSON.parse(raw)));
  } catch (e) {
    console.error('[whatsapp webhook]', e);
    await logWebhook(`error saving: ${(e as Error).message.slice(0, 200)}`, raw);
    return new NextResponse('error', { status: 500 }); // Meta retries later
  }
  await logWebhook('ok', raw);
  return NextResponse.json({ ok: true });
}
