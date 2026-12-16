// CRM: one record per customer, built from Shopify orders and WhatsApp chats (pure, no database).
// A customer is identified by their phone number in international form (the same as their WhatsApp id);
// orders without a phone are joined by email address. Keys look like "p:27821234567" or "e:anna@x.com".
import { intlPhone } from './labels';

export type CrmOrder = { id: string; name: string; placedAt: Date; stage: string; customerName: string; email: string | null; phone: string | null; city: string | null; province: string | null; trackingNumber?: string | null; trackingCompany?: string | null; shipBy?: Date };
export type CrmChat = { waId: string; name: string | null; orderId: string | null; lastMessageAt: Date | null; lastInboundAt: Date | null; lastDirection: string | null; lastPreview: string | null; unread: number; archived: boolean };
export type Customer = {
  key: string; name: string; phone: string | null; waId: string | null; emails: string[]; city: string | null;
  orders: CrmOrder[]; chat: CrmChat | null;
  lastOrderAt: Date | null; lastContactAt: Date | null; lastActivityAt: Date | null;
  openOrders: number; waiting: boolean;
};

const OPEN = new Set(['NEW', 'SENT', 'ACCEPTED', 'MANUFACTURING', 'PACKING', 'PACKED', 'SHIPPED']);
const normEmail = (e: string | null | undefined) => (e ?? '').trim().toLowerCase() || null;
const max = (...d: (Date | null | undefined)[]) => d.reduce<Date | null>((m, x) => (x && (!m || x > m) ? x : m), null);

export const keyForPhone = (waId: string) => `p:${waId}`;
export const keyForEmail = (email: string) => `e:${email.toLowerCase()}`;
/** Keys go in URLs; ":" and "@" are fine once encoded. */
export const customerHref = (key: string) => `/hq/customers/${encodeURIComponent(key)}`;

export function buildCustomers(orders: CrmOrder[], chats: CrmChat[]): Customer[] {
  const byKey = new Map<string, Customer>();
  const emailToKey = new Map<string, string>();
  const blank = (key: string, name: string): Customer => ({ key, name, phone: null, waId: null, emails: [], city: null, orders: [], chat: null, lastOrderAt: null, lastContactAt: null, lastActivityAt: null, openOrders: 0, waiting: false });

  // Newest first so names, cities and emails come from the latest order.
  const sorted = [...orders].sort((a, b) => b.placedAt.getTime() - a.placedAt.getTime());
  // Pass 1: orders with a phone define customers, and claim their email addresses.
  for (const o of sorted) {
    const p = intlPhone(o.phone); if (!p) continue;
    const key = keyForPhone(p);
    const c = byKey.get(key) ?? blank(key, o.customerName);
    if (!byKey.has(key)) { c.phone = o.phone; c.waId = p; c.city = o.city; byKey.set(key, c); }
    c.orders.push(o);
    const e = normEmail(o.email);
    if (e) { if (!c.emails.includes(e)) c.emails.push(e); if (!emailToKey.has(e)) emailToKey.set(e, key); }
  }
  // Pass 2: orders without a phone join by email, or start an email-only customer.
  for (const o of sorted) {
    if (intlPhone(o.phone)) continue;
    const e = normEmail(o.email);
    const key = (e && emailToKey.get(e)) ?? (e ? keyForEmail(e) : `o:${o.id}`);
    const c = byKey.get(key) ?? blank(key, o.customerName);
    if (!byKey.has(key)) { c.city = o.city; byKey.set(key, c); if (e) emailToKey.set(e, key); }
    c.orders.push(o);
    if (e && !c.emails.includes(e)) c.emails.push(e);
  }
  // WhatsApp chats: attach to the customer with that number, or create a chat-only customer.
  for (const ch of chats) {
    const key = keyForPhone(ch.waId);
    const c = byKey.get(key) ?? blank(key, ch.name || `+${ch.waId}`);
    if (!byKey.has(key)) { c.waId = ch.waId; c.phone = `+${ch.waId}`; byKey.set(key, c); }
    c.chat = ch;
  }
  for (const c of byKey.values()) {
    c.orders.sort((a, b) => b.placedAt.getTime() - a.placedAt.getTime());
    c.lastOrderAt = c.orders[0]?.placedAt ?? null;
    c.lastContactAt = c.chat?.lastMessageAt ?? null;
    c.lastActivityAt = max(c.lastOrderAt, c.lastContactAt);
    c.openOrders = c.orders.filter((o) => OPEN.has(o.stage)).length;
    c.waiting = !!c.chat && !c.chat.archived && c.chat.lastDirection === 'in';
  }
  return [...byKey.values()].sort((a, b) => (b.lastActivityAt?.getTime() ?? 0) - (a.lastActivityAt?.getTime() ?? 0));
}

/** Search across name, phone, email, city and order numbers. */
export function matchesCustomer(c: Customer, q: string): boolean {
  const s = q.trim().toLowerCase(); if (!s) return true;
  const digits = s.replace(/\D/g, '');
  const hay = [c.name, c.city ?? '', ...c.emails, ...c.orders.map((o) => o.name)].join(' ').toLowerCase();
  if (hay.includes(s)) return true;
  if (digits.length >= 4 && c.waId) {
    const local = c.waId.startsWith('27') ? `0${c.waId.slice(2)}` : c.waId;
    return c.waId.includes(digits) || local.includes(digits);
  }
  return false;
}
