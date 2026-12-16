import 'server-only';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import { db, schema } from './db';
import { buildCustomers, type Customer } from './crm-core';

export { customerHref, matchesCustomer, type Customer } from './crm-core';

/** Every customer, newest activity first: Shopify orders + WhatsApp chats merged per person. */
export async function loadCustomers(): Promise<Customer[]> {
  const [orders, chats] = await Promise.all([
    db.select({
      id: schema.orders.id, name: schema.orders.name, placedAt: schema.orders.placedAt, stage: schema.orders.stage,
      customerName: schema.orders.customerName, email: schema.orders.email, phone: schema.orders.phone,
      city: schema.orders.city, province: schema.orders.province, trackingNumber: schema.orders.trackingNumber,
      trackingCompany: schema.orders.trackingCompany, shipBy: schema.orders.shipBy,
    }).from(schema.orders),
    db.select().from(schema.waContacts),
  ]);
  return buildCustomers(orders, chats);
}

/** One customer with their message history (WhatsApp and emails) and note. */
export async function loadCustomer(key: string) {
  const c = (await loadCustomers()).find((x) => x.key === key);
  if (!c) return null;
  const [messages, emails, [note]] = await Promise.all([
    c.waId ? db.select().from(schema.waMessages).where(eq(schema.waMessages.waId, c.waId)).orderBy(desc(schema.waMessages.createdAt)).limit(30) : Promise.resolve([]),
    db.select().from(schema.customerEmails).where(eq(schema.customerEmails.customerKey, key)).orderBy(desc(schema.customerEmails.createdAt)).limit(50),
    db.select().from(schema.customerNotes).where(eq(schema.customerNotes.customerKey, key)),
  ]);
  const lines = c.orders.length
    ? await db.select({ orderId: schema.lineItems.orderId, title: schema.lineItems.title, quantity: schema.lineItems.quantity })
      .from(schema.lineItems).where(inArray(schema.lineItems.orderId, c.orders.map((o) => o.id))).orderBy(asc(schema.lineItems.title))
    : [];
  return { customer: c, messages: messages.reverse(), emails, note: note ?? null, lines };
}
