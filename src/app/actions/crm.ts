'use server';
// CRM actions (HQ only): email a customer, keep a note.
import { revalidatePath } from 'next/cache';
import { eq } from 'drizzle-orm';
import { getUser, actorLabel } from '@/lib/auth';
import { db, schema } from '@/lib/db';
import type { User } from '@/lib/db/schema';
import { sendEmail } from '@/lib/notify';
import { customerHref } from '@/lib/crm-core';
import { logEvent } from '@/lib/data';
import type { Res } from './orders';

async function requireHQ(): Promise<User> {
  const u = await getUser();
  if (!u || u.role !== 'HQ') throw new Error('Not allowed');
  return u;
}
const EMAIL_RE = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

export async function emailCustomer(key: string, _p: Res, fd: FormData): Promise<Res> {
  const u = await requireHQ();
  const to = String(fd.get('to') ?? '').trim();
  const subject = String(fd.get('subject') ?? '').trim();
  const body = String(fd.get('body') ?? '').trim();
  const orderId = String(fd.get('orderId') ?? '') || null;
  if (!EMAIL_RE.test(to)) return { error: 'Enter one valid email address.' };
  if (!subject) return { error: 'Add a subject.' };
  if (!body) return { error: 'Write the message.' };
  const r = await sendEmail(to, subject, body);
  const status = r.sent ? 'sent' : r.reason?.startsWith('Email is not set up') ? 'not_configured' : 'failed';
  await db.insert(schema.customerEmails).values({ customerKey: key, orderId, to, subject, body, status, error: r.sent ? null : r.reason ?? null, sentBy: actorLabel(u) });
  if (orderId) await logEvent({ orderId, userId: u.id, actor: actorLabel(u), text: r.sent ? `Emailed the customer: “${subject}”` : `Email to the customer not sent (${r.reason})`, internal: true });
  revalidatePath(customerHref(key));
  return r.sent ? { ok: `Email sent to ${to}` } : { error: `Not sent: ${r.reason}` };
}

export async function saveCustomerNote(key: string, _p: Res, fd: FormData): Promise<Res> {
  const u = await requireHQ();
  const note = String(fd.get('note') ?? '').trim().slice(0, 4000);
  if (!note) {
    await db.delete(schema.customerNotes).where(eq(schema.customerNotes.customerKey, key));
  } else {
    await db.insert(schema.customerNotes).values({ customerKey: key, note, updatedBy: actorLabel(u), updatedAt: new Date() })
      .onConflictDoUpdate({ target: schema.customerNotes.customerKey, set: { note, updatedBy: actorLabel(u), updatedAt: new Date() } });
  }
  revalidatePath(customerHref(key));
  return { ok: note ? 'Note saved' : 'Note removed' };
}
