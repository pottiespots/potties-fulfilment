import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { clean, webhookLog } from '@/lib/whatsapp';

export const dynamic = 'force-dynamic';

// Public on purpose and content-free: when Meta last called the webhook and whether it was accepted.
export async function GET() {
  // A one-way fingerprint of the app secret the site really uses (cannot be turned back into the secret),
  // so it can be compared with the secret shown in Meta without revealing it.
  const secret = clean(process.env.WHATSAPP_APP_SECRET);
  const appSecret = secret ? { length: secret.length, fingerprint: crypto.createHash('sha256').update(secret).digest('hex').slice(0, 8) } : null;
  return NextResponse.json({ ...(await webhookLog()), appSecret, deploy: (process.env.COMMIT_REF ?? '').slice(0, 7) }, { headers: { 'Cache-Control': 'no-store' } });
}
