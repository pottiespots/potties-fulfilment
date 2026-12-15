'use server';
// WhatsApp inbox actions (HQ only).
import { revalidatePath } from 'next/cache';
import { and, desc, eq } from 'drizzle-orm';
import { getUser, actorLabel } from '@/lib/auth';
import { db, schema } from '@/lib/db';
import type { User } from '@/lib/db/schema';
import { intlPhone } from '@/lib/labels';
import { windowOpen } from '@/lib/whatsapp-parse';
import { markReadOnWhatsApp, matchOrder, sendTemplate, sendText, waSubscribeWebhooks, whatsappConfigured } from '@/lib/whatsapp';
import type { Res } from './orders';

async function requireHQ(): Promise<User> {
  const u = await getUser();
  if (!u || u.role !== 'HQ') throw new Error('Not allowed');
  return u;
}
const done = (msg: string): Res => { revalidatePath('/hq/whatsapp'); return { ok: msg }; };

/** Saves an outgoing message first (so it shows straight away), then sends it and records WhatsApp's id or the error. */
async function sendAndRecord(u: User, waId: string, type: string, body: string, send: () => Promise<string>, replyTo?: string | null): Promise<Res> {
  const localId = `local-${crypto.randomUUID()}`;
  const now = new Date();
  await db.insert(schema.waMessages).values({ id: localId, waId, direction: 'out', type, body, status: 'sending', sentBy: actorLabel(u), replyTo: replyTo ?? null, createdAt: now });
  await db.update(schema.waContacts).set({ lastMessageAt: now, lastDirection: 'out', lastPreview: body.slice(0, 140), unread: 0 }).where(eq(schema.waContacts.waId, waId));
  try {
    const id = await send();
    await db.update(schema.waMessages).set({ id, status: 'sent' }).where(eq(schema.waMessages.id, localId));
    return done('Sent');
  } catch (e) {
    await db.update(schema.waMessages).set({ status: 'failed', error: (e as Error).message }).where(eq(schema.waMessages.id, localId));
    revalidatePath('/hq/whatsapp');
    return { error: (e as Error).message };
  }
}

export async function sendWhatsApp(waId: string, _p: Res, fd: FormData): Promise<Res> {
  const u = await requireHQ();
  if (!whatsappConfigured()) return { error: 'WhatsApp is not connected yet.' };
  const body = String(fd.get('body') ?? '').trim().slice(0, 4096);
  if (!body) return { error: 'Type a message first.' };
  const [c] = await db.select().from(schema.waContacts).where(eq(schema.waContacts.waId, waId));
  if (!c) return { error: 'Conversation not found.' };
  if (!windowOpen(c.lastInboundAt)) return { error: 'More than 24 hours since the customer last wrote. WhatsApp only allows an approved template now.' };
  const replyTo = String(fd.get('replyTo') ?? '') || null;
  return sendAndRecord(u, waId, 'text', body, () => sendText(waId, body, replyTo), replyTo);
}

/** Template message: to start a conversation, or after the 24-hour window. `to` is a phone number for a new conversation. */
export async function sendWhatsAppTemplate(_p: Res, fd: FormData): Promise<Res> {
  const u = await requireHQ();
  if (!whatsappConfigured()) return { error: 'WhatsApp is not connected yet.' };
  const waId = intlPhone(String(fd.get('to') ?? ''));
  if (!waId) return { error: 'Enter the customer’s phone number (e.g. 082 123 4567 or +264 81 …).' };
  const [name, language] = String(fd.get('template') ?? '').split('|');
  if (!name || !language) return { error: 'Choose a template.' };
  const params: string[] = [];
  for (let i = 1; fd.has(`p${i}`); i++) {
    const v = String(fd.get(`p${i}`) ?? '').trim();
    if (!v) return { error: `Fill in field {{${i}}} of the template.` };
    params.push(v);
  }
  await db.insert(schema.waContacts).values({ waId, name: String(fd.get('name') ?? '').trim() || null, orderId: await matchOrder(waId) }).onConflictDoNothing();
  const preview = String(fd.get('preview') ?? '') || `Template: ${name}`;
  const text = params.reduce((t, p, i) => t.replaceAll(`{{${i + 1}}}`, p), preview);
  const r = await sendAndRecord(u, waId, 'template', text, () => sendTemplate(waId, name, language, params));
  if (r?.ok) return { ok: `Template sent to +${waId}` };
  return r;
}

export async function markConversationRead(waId: string): Promise<Res> {
  await requireHQ();
  const [c] = await db.select().from(schema.waContacts).where(eq(schema.waContacts.waId, waId));
  if (!c || !c.unread) return null;
  await db.update(schema.waContacts).set({ unread: 0 }).where(eq(schema.waContacts.waId, waId));
  const [last] = await db.select({ id: schema.waMessages.id }).from(schema.waMessages)
    .where(and(eq(schema.waMessages.waId, waId), eq(schema.waMessages.direction, 'in'))).orderBy(desc(schema.waMessages.createdAt)).limit(1);
  if (last && whatsappConfigured()) { try { await markReadOnWhatsApp(last.id); } catch { /* blue ticks are a nicety */ } }
  revalidatePath('/hq', 'layout');
  return null;
}

export async function linkConversationOrder(waId: string, _p: Res, fd: FormData): Promise<Res> {
  await requireHQ();
  const orderId = String(fd.get('orderId') ?? '') || null;
  await db.update(schema.waContacts).set({ orderId }).where(eq(schema.waContacts.waId, waId));
  return done(orderId ? 'Linked to the order' : 'Unlinked');
}

export async function setConversationArchived(waId: string, archived: boolean): Promise<Res> {
  await requireHQ();
  await db.update(schema.waContacts).set({ archived, ...(archived ? { unread: 0 } : {}) }).where(eq(schema.waContacts.waId, waId));
  revalidatePath('/hq', 'layout');
  return { ok: archived ? 'Archived' : 'Moved back to the inbox' };
}

/** Takes a chat off "Waiting for reply" (and the dashboard's Needs attention) without sending anything.
 *  A new message from the customer puts it back automatically. */
export async function markNoReplyNeeded(waId: string): Promise<Res> {
  const u = await requireHQ();
  await db.update(schema.waContacts).set({ lastDirection: 'done', unread: 0 }).where(and(eq(schema.waContacts.waId, waId), eq(schema.waContacts.lastDirection, 'in')));
  console.info('[whatsapp] no reply needed', waId, 'by', u.name);
  revalidatePath('/hq', 'layout');
  return { ok: 'Marked: no reply needed' };
}

export async function subscribeWhatsAppWebhooks(): Promise<Res> {
  await requireHQ();
  try { await waSubscribeWebhooks(); } catch (e) { return { error: (e as Error).message }; }
  revalidatePath('/hq/setup');
  return { ok: 'Done: this WhatsApp account now sends its messages to the dashboard.' };
}
