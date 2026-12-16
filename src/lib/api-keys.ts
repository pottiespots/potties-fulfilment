import 'server-only';
import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import { db, schema } from './db';
import type { ApiKey } from './db/schema';

// Access keys for automations such as Claude (made on Logins → Check connections → Claude access).
// The key is shown once; only its SHA-256 hash is stored, so a database leak does not reveal it.
const hash = (k: string) => crypto.createHash('sha256').update(k).digest('hex');

export function newKeyValue() {
  return `pd_${crypto.randomBytes(32).toString('base64url')}`;
}

export async function createApiKey(name: string, createdBy: string) {
  const key = newKeyValue();
  await db.insert(schema.apiKeys).values({ name, prefix: key.slice(0, 9), hash: hash(key), scope: 'read', createdBy });
  return key;
}

/** Returns the key record, or a 401 response. Records when and where each key was last used. */
export async function checkApiKey(req: Request): Promise<ApiKey | NextResponse> {
  const given = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!given.startsWith('pd_')) return NextResponse.json({ error: 'Missing or wrong access key. Send it as: Authorization: Bearer pd_…' }, { status: 401 });
  const [k] = await db.select().from(schema.apiKeys).where(and(eq(schema.apiKeys.hash, hash(given)), isNull(schema.apiKeys.revokedAt)));
  if (!k) return NextResponse.json({ error: 'This access key is not valid or was revoked.' }, { status: 401 });
  const path = new URL(req.url).pathname + new URL(req.url).search;
  await db.update(schema.apiKeys).set({ lastUsedAt: new Date(), lastUsedPath: path.slice(0, 300) }).where(eq(schema.apiKeys.id, k.id));
  return k;
}
