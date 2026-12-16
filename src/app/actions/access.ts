'use server';
// Access keys for Claude / automations (HQ only).
import { revalidatePath } from 'next/cache';
import { eq } from 'drizzle-orm';
import { getUser, actorLabel } from '@/lib/auth';
import { db, schema } from '@/lib/db';
import { createApiKey } from '@/lib/api-keys';
import { FOUNDRY_EMAIL_KEY, sendEmail } from '@/lib/notify';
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

/** Sends a test email to HQ only (never the foundry). */
export async function sendTestEmail(): Promise<Res> {
  const u = await requireHQ();
  const to = process.env.HQ_NOTIFY_EMAIL;
  if (!to) return { error: 'HQ_NOTIFY_EMAIL is not set in Netlify.' };
  const r = await sendEmail(to, 'Potties order desk: test email', `This is a test from the Potties order desk, sent by ${actorLabel(u)}.\n\nIf you can read this, email is working. Nothing was sent to the foundry.`);
  return r.sent ? { ok: `Test email sent to ${to}. Check that inbox (and spam).` } : { error: `Not sent: ${r.reason ?? 'unknown error'}` };
}

export async function setFoundryEmails(on: boolean): Promise<Res> {
  await requireHQ();
  await db.insert(schema.settings).values({ key: FOUNDRY_EMAIL_KEY, value: on ? '1' : '0', updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value: on ? '1' : '0', updatedAt: new Date() } });
  revalidatePath('/hq/setup');
  return { ok: on ? 'Emails to the foundry are ON.' : 'Emails to the foundry are OFF. Nothing will be emailed to them.' };
}
