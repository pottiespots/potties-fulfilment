'use server';
// Access keys for Claude / automations (HQ only).
import { revalidatePath } from 'next/cache';
import { eq } from 'drizzle-orm';
import { getUser, actorLabel } from '@/lib/auth';
import { db, schema } from '@/lib/db';
import { createApiKey } from '@/lib/api-keys';
import type { Res } from './orders';

async function requireHQ() {
  const u = await getUser();
  if (!u || u.role !== 'HQ') throw new Error('Not allowed');
  return u;
}

export async function makeAccessKey(_p: Res, fd: FormData): Promise<Res> {
  const u = await requireHQ();
  const name = String(fd.get('name') ?? '').trim().slice(0, 60) || 'Claude';
  const key = await createApiKey(name, actorLabel(u));
  revalidatePath('/hq/setup');
  return { ok: `New key for “${name}”. Copy it now, it is shown only once: ${key}` };
}

export async function revokeAccessKey(id: string): Promise<Res> {
  await requireHQ();
  await db.update(schema.apiKeys).set({ revokedAt: new Date() }).where(eq(schema.apiKeys.id, id));
  revalidatePath('/hq/setup');
  return { ok: 'Key revoked. Anything using it stops working straight away.' };
}
