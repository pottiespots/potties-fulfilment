import 'server-only';
import crypto from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import { db, schema } from './db';
import { intlPhone } from './labels';
import type { WaEvent } from './whatsapp-parse';

// WhatsApp Business Cloud API (Meta). Settings come from Netlify environment variables:
//   WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN (System User token), WHATSAPP_APP_SECRET,
//   WHATSAPP_VERIFY_TOKEN, WHATSAPP_BUSINESS_ACCOUNT_ID (for templates), optional WHATSAPP_API_VERSION.
const version = () => process.env.WHATSAPP_API_VERSION || 'v23.0';
const base = () => (process.env.WHATSAPP_API_BASE || 'https://graph.facebook.com').replace(/\/$/, '');
// Settings pasted into Netlify sometimes carry spaces, line breaks, quotes or a "Bearer " prefix; tidy them up.
export const clean = (v: string | undefined) => (v ?? '').trim().replace(/^["']|["']$/g, '').replace(/^Bearer\s+/i, '').trim();
const token = () => clean(process.env.WHATSAPP_ACCESS_TOKEN);
const phoneId = () => clean(process.env.WHATSAPP_PHONE_NUMBER_ID);
const wabaId = () => clean(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID);
export const whatsappConfigured = () => !!(phoneId() && token());

async function graph<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  if (!whatsappConfigured()) throw new Error('WhatsApp is not connected yet. Add the WHATSAPP_ settings in Netlify.');
  const res = await fetch(`${base()}/${version()}/${path}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
    body: init.body ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(explainWaError(json?.error));
  return json as T;
}

/** Meta's error codes in plain words. */
export function explainWaError(e: { code?: number; error_subcode?: number; message?: string; error_data?: { details?: string } } | undefined): string {
  const code = e?.code;
  if (code === 131047) return 'More than 24 hours since the customer last wrote, so WhatsApp only allows an approved template message.';
  if (code === 190) {
    const why: Record<number, string> = { 463: 'it has expired (probably the 24-hour token from API Setup)', 460: 'it was cancelled when a password changed', 467: 'it is not valid (copied incompletely, or replaced by a newer token)', 458: 'the app was removed from the system user' };
    return `Meta rejected the WhatsApp access token: ${why[e?.error_subcode ?? 0] ?? 'it is not valid'}. Generate a new System User token (Business Settings → System users → Generate token, expiry Never) and paste it into WHATSAPP_ACCESS_TOKEN. Meta said: ${e?.message ?? 'no details'}`;
  }
  if (code === 131026) return 'This number cannot receive WhatsApp messages (not on WhatsApp, or an old app version).';
  if (code === 132001) return 'That template does not exist in this language, or is not approved yet.';
  if (code === 131030) return 'This number is not on the test number’s allowed list (Meta test mode). Add it under WhatsApp > API Setup.';
  return `WhatsApp: ${e?.error_data?.details || e?.message || 'unknown error'}${code ? ` (code ${code})` : ''}`;
}

/** Checks X-Hub-Signature-256 (HMAC of the raw body with the Meta app secret). */
export function verifyWaSignature(raw: string, header: string | null): boolean {
  const secret = clean(process.env.WHATSAPP_APP_SECRET);
  if (!secret || !header?.startsWith('sha256=')) return false;
  const digest = 'sha256=' + crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex');
  const a = Buffer.from(digest), b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------------- sending ----------------
type SendResult = { messages: { id: string }[] };
export async function sendText(to: string, body: string, replyTo?: string | null) {
  const r = await graph<SendResult>(`${phoneId()}/messages`, { method: 'POST', body: {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: true, body },
    ...(replyTo ? { context: { message_id: replyTo } } : {}),
  } });
  return r.messages[0].id;
}

export async function sendTemplate(to: string, name: string, language: string, params: string[]) {
  const r = await graph<SendResult>(`${phoneId()}/messages`, { method: 'POST', body: {
    messaging_product: 'whatsapp', to, type: 'template',
    template: { name, language: { code: language }, ...(params.length ? { components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] } : {}) },
  } });
  return r.messages[0].id;
}

/** Blue ticks for the customer. */
export async function markReadOnWhatsApp(messageId: string) {
  await graph(`${phoneId()}/messages`, { method: 'POST', body: { messaging_product: 'whatsapp', status: 'read', message_id: messageId } });
}

/** The connected number, as Meta shows it. Used by Logins -> Check connections. */
export type WaPhoneInfo = {
  display_phone_number: string; verified_name: string; quality_rating?: string;
  platform_type?: string; // CLOUD_API when the number is on the Cloud API
  is_on_biz_app?: boolean; // true = coexistence: still used in the WhatsApp Business app on the phone
  status?: string; code_verification_status?: string; messaging_limit_tier?: string;
};
export async function waPhoneInfo(): Promise<WaPhoneInfo> {
  const id = phoneId();
  try {
    return await graph<WaPhoneInfo>(`${id}?fields=display_phone_number,verified_name,quality_rating,platform_type,is_on_biz_app,status,code_verification_status,messaging_limit_tier`);
  } catch {
    // Older API versions don't know every field; the basics are enough.
    return graph<WaPhoneInfo>(`${id}?fields=display_phone_number,verified_name,quality_rating`);
  }
}

// ---------------- which WhatsApp Business Account owns the number ----------------
// The WHATSAPP_BUSINESS_ACCOUNT_ID setting is easy to get wrong (Meta shows several look-alike IDs, and one
// business can have duplicate accounts). So we ask Meta which accounts the token can use, and pick the one
// that owns WHATSAPP_PHONE_NUMBER_ID. Falls back to the setting if Meta can't tell us.
type WabaFind = { inUse: string; configured: string; auto: boolean; verified: boolean; candidates: string[]; note: string | null };
let wabaCache: { at: number; key: string; v: WabaFind } | null = null;
async function ownsPhone(waba: string): Promise<boolean> {
  try {
    const r = await graph<{ data: { id: string }[] }>(`${waba}/phone_numbers?fields=id&limit=100`);
    return r.data.some((p) => p.id === phoneId());
  } catch { return false; }
}
export async function waFindWaba(): Promise<WabaFind> {
  const configured = wabaId(), key = `${configured}|${phoneId()}|${token().slice(-8)}`;
  if (wabaCache && wabaCache.key === key && Date.now() - wabaCache.at < (wabaCache.v.verified ? 30 * 60e3 : 60e3)) return wabaCache.v;
  let v: WabaFind = { inUse: configured, configured, auto: false, verified: false, candidates: [], note: null };
  if (configured && await ownsPhone(configured)) v.verified = true;
  else {
    try {
      type Dbg = { data: { granular_scopes?: { scope: string; target_ids?: string[] }[] } };
      const d = await graph<Dbg>(`debug_token?input_token=${encodeURIComponent(token())}`);
      const ids = [...new Set((d.data.granular_scopes ?? [])
        .filter((g) => g.scope.startsWith('whatsapp_business')).flatMap((g) => g.target_ids ?? []))];
      v.candidates = ids;
      for (const id of ids) if (await ownsPhone(id)) { v = { ...v, inUse: id, auto: true, verified: true }; break; }
      if (!v.verified) v.note = ids.length
        ? `The token can use WhatsApp account${ids.length === 1 ? '' : 's'} ${ids.join(', ')}, but none of them owns this number.`
        : 'The token has no WhatsApp accounts assigned. In Business Settings → System users → Assign assets, give it the WhatsApp account that owns this number (Full control).';
    } catch (e) { v.note = `Could not ask Meta which accounts the token can use: ${(e as Error).message}`; }
  }
  if (v.inUse) wabaCache = { at: Date.now(), key, v };
  return v;
}

/** Is this app (the one the access token belongs to) subscribed to the WhatsApp account's webhooks? */
export async function waWebhookSubscribed(): Promise<{ subscribed: boolean; appName: string | null }> {
  const waba = await waFindWaba().then((f) => f.inUse);
  if (!waba) return { subscribed: false, appName: null };
  const [app, subs] = await Promise.all([
    graph<{ id: string; name: string }>('app'),
    graph<{ data: { whatsapp_business_api_data?: { id: string; name?: string } }[] }>(`${waba}/subscribed_apps`),
  ]);
  return { subscribed: subs.data.some((d) => d.whatsapp_business_api_data?.id === app.id), appName: app.name };
}

/** Sends this WhatsApp account's messages to the app's webhook (the dashboard). */
export async function waSubscribeWebhooks() {
  const waba = await waFindWaba().then((f) => f.inUse);
  if (!waba) throw new Error('Set WHATSAPP_BUSINESS_ACCOUNT_ID first.');
  await graph(`${waba}/subscribed_apps`, { method: 'POST' });
}

export type WaTemplate = { name: string; language: string; category: string; body: string; params: number };
/** Approved message templates (needed to write first, or after the 24-hour window). */
export async function listTemplates(): Promise<WaTemplate[]> {
  const waba = await waFindWaba().then((f) => f.inUse);
  if (!waba) return [];
  type T = { name: string; language: string; status: string; category: string; components: { type: string; text?: string }[] };
  const r = await graph<{ data: T[] }>(`${waba}/message_templates?fields=name,language,status,category,components&limit=100`);
  return r.data.filter((t) => t.status === 'APPROVED').map((t) => {
    const body = t.components.find((c) => c.type === 'BODY')?.text ?? '';
    return { name: t.name, language: t.language, category: t.category, body, params: Math.max(0, ...[...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]))) };
  });
}

/** Downloads a media file the customer sent (images, voice notes, documents). */
export async function downloadMedia(mediaId: string): Promise<{ data: Buffer; mime: string }> {
  const meta = await graph<{ url: string; mime_type: string }>(mediaId);
  // Meta returns its own CDN address; in local tests it points at the fake API.
  const url = process.env.WHATSAPP_API_BASE ? meta.url.replace(/^https?:\/\/[^/]+/, base()) : meta.url;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token()}` } });
  if (!res.ok) throw new Error(`WhatsApp media download failed (${res.status})`);
  return { data: Buffer.from(await res.arrayBuffer()), mime: meta.mime_type };
}

// ---------------- storing webhook events ----------------
/** The most recent order whose phone number matches this WhatsApp number. */
export async function matchOrder(waId: string): Promise<string | null> {
  const rows = await db.select({ id: schema.orders.id, phone: schema.orders.phone }).from(schema.orders).orderBy(desc(schema.orders.placedAt));
  return rows.find((o) => intlPhone(o.phone) === waId)?.id ?? null;
}

export async function ingest(events: WaEvent[]) {
  for (const e of events) {
    if (e.kind === 'status') {
      // Only move forward: sent -> delivered -> read; failed always wins.
      const rank: Record<string, number> = { sending: 0, sent: 1, delivered: 2, read: 3, failed: 9 };
      const [m] = await db.select().from(schema.waMessages).where(eq(schema.waMessages.id, e.id));
      if (m && (rank[e.status] ?? 0) > (rank[m.status] ?? 0)) {
        await db.update(schema.waMessages).set({ status: e.status, error: e.error }).where(eq(schema.waMessages.id, e.id));
      }
      continue;
    }
    const [existing] = await db.select({ id: schema.waMessages.id }).from(schema.waMessages).where(eq(schema.waMessages.id, e.id));
    if (existing) continue; // Meta can deliver the same webhook twice
    const [contact] = await db.select().from(schema.waContacts).where(eq(schema.waContacts.waId, e.waId));
    if (!contact) {
      await db.insert(schema.waContacts).values({ waId: e.waId, name: e.name, orderId: await matchOrder(e.waId) }).onConflictDoNothing();
    } else if (e.name && e.name !== contact.name) {
      await db.update(schema.waContacts).set({ name: e.name }).where(eq(schema.waContacts.waId, e.waId));
    }
    await db.insert(schema.waMessages).values({
      id: e.id, waId: e.waId, direction: e.direction, type: e.type, body: e.body, mediaId: e.mediaId, mediaMime: e.mediaMime,
      filename: e.filename, status: e.direction === 'in' ? 'received' : 'sent', sentBy: e.echo ? 'WhatsApp app' : null, replyTo: e.replyTo, createdAt: e.at,
    }).onConflictDoNothing();
    const preview = (e.body || `[${e.type}]`).slice(0, 140);
    if (e.direction === 'in') {
      await db.update(schema.waContacts).set({
        lastMessageAt: e.at, lastInboundAt: e.at, lastDirection: 'in', lastPreview: preview, archived: false,
        unread: sql`${schema.waContacts.unread} + 1`,
      }).where(eq(schema.waContacts.waId, e.waId));
    } else {
      await db.update(schema.waContacts).set({ lastMessageAt: e.at, lastDirection: 'out', lastPreview: preview, unread: 0 }).where(eq(schema.waContacts.waId, e.waId));
    }
  }
}

/** Changes whenever a message arrives, a delivery status moves, or unread counts change. The inbox compares it to know when to refresh. */
export async function waStamp(): Promise<{ stamp: string; unread: number }> {
  const r = await db.execute(sql`select
    (select max(created_at)::text from wa_messages) as latest,
    (select string_agg(status, '') from (select status from wa_messages where direction = 'out' order by created_at desc limit 30) s) as statuses,
    (select coalesce(sum(unread), 0)::int from wa_contacts where not archived) as unread`);
  const row = r.rows[0] as { latest: string | null; statuses: string | null; unread: number };
  return { stamp: `${row.latest ?? ''}|${row.statuses ?? ''}|${row.unread}`, unread: Number(row.unread) };
}

// ---------------- webhook diagnostics ----------------
// What happened to the last calls from Meta, so "messages don't arrive" can be explained (shown on Setup
// and at /api/whatsapp/status). Stores no message content: only time, result and the webhook field names.
export type WaHookLog = { at: string; result: string; fields: string[] };
const HOOK_KEY = 'wa_webhook_last', HOOK_OK_KEY = 'wa_webhook_last_ok';
export async function logWebhook(result: string, raw: string) {
  let fields: string[] = [];
  try {
    const j = JSON.parse(raw) as { entry?: { changes?: { field?: string }[] }[] };
    fields = [...new Set((j.entry ?? []).flatMap((e) => (e.changes ?? []).map((c) => String(c.field ?? '?'))))].slice(0, 5);
  } catch { fields = ['(not JSON)']; }
  const v: WaHookLog = { at: new Date().toISOString(), result, fields };
  const put = (key: string) => db.insert(schema.settings).values({ key, value: JSON.stringify(v), updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value: JSON.stringify(v), updatedAt: new Date() } });
  try { await put(HOOK_KEY); if (result === 'ok') await put(HOOK_OK_KEY); } catch (e) { console.error('[whatsapp webhook log]', e); }
}
export async function webhookLog(): Promise<{ last: WaHookLog | null; lastOk: WaHookLog | null }> {
  const rows = await db.select().from(schema.settings).where(sql`${schema.settings.key} in (${HOOK_KEY}, ${HOOK_OK_KEY})`);
  const get = (k: string) => { const r = rows.find((x) => x.key === k); try { return r ? JSON.parse(r.value) as WaHookLog : null; } catch { return null; } };
  return { last: get(HOOK_KEY), lastOk: get(HOOK_OK_KEY) };
}
