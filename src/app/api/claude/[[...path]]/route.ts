import { NextResponse } from 'next/server';
import { and, desc, eq, ilike, inArray, isNull, or } from 'drizzle-orm';
import { db, schema } from '@/lib/db';
import { checkApiKey } from '@/lib/api-keys';
import { getOrder, listOrders } from '@/lib/data';
import { loadCustomer, loadCustomers, matchesCustomer, type Customer } from '@/lib/crm';
import { STAGE_LABEL, urgency } from '@/lib/rules';
import type { Stage } from '@/lib/db/schema';
import { loadStock } from '@/lib/stock';

// Read-only access for Claude (or another assistant) with an access key from Logins → Check connections.
//   GET /api/claude                     what is available
//   GET /api/claude/overview            what needs attention today
//   GET /api/claude/orders?q=&stage=    orders (newest first)
//   GET /api/claude/orders/<#PT1234 or id>
//   GET /api/claude/customers?q=&f=waiting|open|leads
//   GET /api/claude/customers/<key>     orders, WhatsApp and email history, note
//   GET /api/claude/whatsapp?waiting=1  chats
//   GET /api/claude/invoices?unpaid=1   supplier invoices
//   GET /api/claude/stock               all stock, checked against Shopify
// Nothing here can change, send or delete anything.
export const dynamic = 'force-dynamic';

const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const OPEN: Stage[] = ['NEW', 'SENT', 'ACCEPTED', 'MANUFACTURING', 'PACKING', 'PACKED', 'SHIPPED'];
const rands = (c: number | null | undefined) => (c == null ? null : Math.round(c) / 100);
const customerSummary = (c: Customer) => ({
  key: c.key, name: c.name, phone: c.phone, emails: c.emails, city: c.city, orders: c.orders.length, openOrders: c.openOrders,
  latestOrder: c.orders[0] ? { name: c.orders[0].name, stage: c.orders[0].stage, placedAt: c.orders[0].placedAt } : null,
  whatsapp: c.chat ? { waitingForReply: c.waiting, unread: c.chat.unread, lastMessageAt: c.chat.lastMessageAt, lastPreview: c.chat.lastPreview } : null,
});

export async function GET(req: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const key = await checkApiKey(req);
  if (key instanceof NextResponse) return key;
  const [what, id] = (await ctx.params).path ?? [];
  const u = new URL(req.url);
  const now = new Date();

  if (!what) return json({ scope: key.scope, endpoints: ['overview', 'orders', 'orders/<name or id>', 'customers', 'customers/<key>', 'whatsapp', 'invoices', 'stock'] });

  if (what === 'overview') {
    const [orders, chats, unpaid] = await Promise.all([
      listOrders('HQ'),
      db.select().from(schema.waContacts).where(and(eq(schema.waContacts.lastDirection, 'in'), eq(schema.waContacts.archived, false))),
      db.select().from(schema.supplierInvoices).where(isNull(schema.supplierInvoices.paidAt)),
    ]);
    const open = orders.filter((o) => OPEN.includes(o.stage));
    return json({
      now,
      ordersByStage: Object.fromEntries(OPEN.map((s) => [STAGE_LABEL[s], open.filter((o) => o.stage === s).length])),
      lateOrders: open.filter((o) => urgency(o.stage, o.shipBy, now) === 'late').map((o) => ({ name: o.name, id: o.id, customer: o.customerName, stage: o.stage, shipBy: o.shipBy })),
      openQuestions: open.filter((o) => o.openQuestion).map((o) => ({ name: o.name, question: o.openQuestion })),
      whatsappWaitingForReply: chats.map((c) => ({ waId: c.waId, name: c.name, since: c.lastInboundAt, preview: c.lastPreview })),
      unpaidInvoices: unpaid.map((i) => ({ supplier: i.supplierLabel ?? i.supplier, number: i.number, amountRands: rands(i.amountCents), dueAt: i.dueAt, overdue: i.dueAt < now })),
    });
  }

  if (what === 'orders' && !id) {
    const q = (u.searchParams.get('q') ?? '').trim();
    const stage = u.searchParams.get('stage') as Stage | null;
    const limit = Math.min(200, Number(u.searchParams.get('limit')) || 50);
    const conds = [
      ...(q ? [or(ilike(schema.orders.name, `%${q}%`), ilike(schema.orders.customerName, `%${q}%`), ilike(schema.orders.email, `%${q}%`), ilike(schema.orders.city, `%${q}%`))] : []),
      ...(stage ? [eq(schema.orders.stage, stage)] : []),
    ];
    const rows = await db.select().from(schema.orders).where(conds.length ? and(...conds) : undefined).orderBy(desc(schema.orders.placedAt)).limit(limit);
    const lines = rows.length ? await db.select().from(schema.lineItems).where(inArray(schema.lineItems.orderId, rows.map((o) => o.id))) : [];
    return json(rows.map((o) => ({
      id: o.id, name: o.name, placedAt: o.placedAt, stage: o.stage, customer: o.customerName, email: o.email, phone: o.phone, city: o.city,
      shipBy: o.shipBy, trackingNumber: o.trackingNumber, courier: o.trackingCompany ?? o.courier,
      items: lines.filter((l) => l.orderId === o.id).map((l) => `${l.quantity} × ${l.title}${l.customText ? ` (${l.customType}: ${l.customText})` : ''}`),
    })));
  }

  if (what === 'orders' && id) {
    const ref = decodeURIComponent(id);
    const [row] = /^[0-9a-f-]{36}$/i.test(ref) ? [{ id: ref }]
      : await db.select({ id: schema.orders.id }).from(schema.orders).where(eq(schema.orders.name, ref.startsWith('#') ? ref : `#${ref}`)).limit(1);
    const o = row ? await getOrder(row.id, 'HQ') : null;
    if (!o) return json({ error: 'Order not found' }, 404);
    const { files, ...rest } = o;
    return json({ ...rest, files: files.map((f) => ({ kind: f.kind, name: f.filename, at: f.createdAt })) });
  }

  if (what === 'customers' && !id) {
    const q = u.searchParams.get('q') ?? '';
    const f = u.searchParams.get('f');
    const all = await loadCustomers();
    const rows = all.filter((c) => matchesCustomer(c, q) && (f === 'waiting' ? c.waiting : f === 'open' ? c.openOrders > 0 : f === 'leads' ? !c.orders.length : true));
    return json({ total: rows.length, customers: rows.slice(0, Math.min(200, Number(u.searchParams.get('limit')) || 50)).map(customerSummary) });
  }

  if (what === 'customers' && id) {
    const d = await loadCustomer(decodeURIComponent(id));
    if (!d) return json({ error: 'Customer not found' }, 404);
    return json({
      ...customerSummary(d.customer), note: d.note?.note ?? null,
      orders: d.customer.orders.map((o) => ({ id: o.id, name: o.name, stage: o.stage, placedAt: o.placedAt, trackingNumber: o.trackingNumber, items: d.lines.filter((l) => l.orderId === o.id).map((l) => `${l.quantity} × ${l.title}`) })),
      whatsapp: d.messages.map((m) => ({ at: m.createdAt, from: m.direction === 'in' ? 'customer' : m.sentBy ?? 'Potties', type: m.type, text: m.body, status: m.status })),
      emails: d.emails.map((e) => ({ at: e.createdAt, to: e.to, subject: e.subject, body: e.body, status: e.status, by: e.sentBy })),
    });
  }

  if (what === 'whatsapp') {
    const waiting = u.searchParams.get('waiting') === '1';
    const rows = await db.select().from(schema.waContacts)
      .where(waiting ? and(eq(schema.waContacts.lastDirection, 'in'), eq(schema.waContacts.archived, false)) : undefined)
      .orderBy(desc(schema.waContacts.lastMessageAt)).limit(100);
    return json(rows.map((c) => ({ waId: c.waId, name: c.name, customerKey: `p:${c.waId}`, lastMessageAt: c.lastMessageAt, lastFrom: c.lastDirection === 'in' ? 'customer' : 'Potties', preview: c.lastPreview, unread: c.unread, archived: c.archived })));
  }

  if (what === 'invoices') {
    const rows = await db.select().from(schema.supplierInvoices)
      .where(u.searchParams.get('unpaid') === '1' ? isNull(schema.supplierInvoices.paidAt) : undefined)
      .orderBy(desc(schema.supplierInvoices.issuedAt)).limit(200);
    return json(rows.map((i) => ({ supplier: i.supplierLabel ?? i.supplier, number: i.number, amountRands: rands(i.amountCents), issuedAt: i.issuedAt, dueAt: i.dueAt, paidAt: i.paidAt, paidRands: rands(i.paidAmountCents) })));
  }

  if (what === 'stock') {
    const { rows, shopify, missingInDashboard } = await loadStock();
    return json({
      shopifyCheckedAt: shopify.at, shopifyError: shopify.error,
      products: rows.map((r) => ({ sku: r.sku, name: r.name, category: r.category, forSale: r.forSale, location: r.location, note: r.note,
        onHand: r.onHand, beingCast: r.inProduction, onOrder: r.onOrder, reservedForOrders: r.allocated, available: r.available,
        madeToOrder: r.madeToOrder, toCastForOrders: r.toMake, valueRands: rands(r.value), shopify: r.shopify })),
      inShopifyNotInDashboard: missingInDashboard,
    });
  }

  return json({ error: `Unknown: ${what}` }, 404);
}
