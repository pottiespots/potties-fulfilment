// Builds the HQ "Needs your attention" list. Pure function so it can be tested.
import type { OrderRow, InvoiceRow, PORow } from './data';
import type { Product } from './db/schema';
import { acceptDeadline, duration, HOUR, isOpen, money, STAGE_LABEL, stillOwed } from './rules';
import { day } from './format';

export type AttentionKind =
  | 'send' | 'question' | 'not-accepted' | 'late' | 'proof' | 'custom-unchecked' | 'tracking-failed' | 'customer-not-emailed' | 'whatsapp'
  | 'invoice-overdue' | 'invoice-due' | 'pop-missing' | 'po-late' | 'low-stock';

export type AttentionGroup = 'orders' | 'invoices' | 'stock';

/** Which Dashboard tab each kind of item belongs to. */
export const ATTENTION_GROUP: Record<AttentionKind, AttentionGroup> = {
  send: 'orders', question: 'orders', 'not-accepted': 'orders', late: 'orders', proof: 'orders', 'custom-unchecked': 'orders', 'tracking-failed': 'orders', 'customer-not-emailed': 'orders', whatsapp: 'orders',
  'invoice-overdue': 'invoices', 'invoice-due': 'invoices', 'pop-missing': 'invoices',
  'po-late': 'stock', 'low-stock': 'stock',
};

export type Attention = {
  sev: 'bad' | 'hot' | 'warn' | 'mute';
  kind: AttentionKind;
  ref: string;            // order name, PO number or SKU
  supplier?: 'LL' | 'FOUNDRY' | 'OTHER';
  supplierLabel?: string | null;
  title: string;
  detail: string;
  orderId?: string;
  invoiceId?: string;
  poId?: string;
  productId?: string;
  href?: string;          // where the action button goes, when it is not an order page
  sortAt?: Date;          // tie-break within the same severity (ship-by or due date)
};

export function buildAttention(input: {
  orders: OrderRow[]; invoices: InvoiceRow[]; pos: PORow[]; llProducts: (Product & { available: number; onOrder: number })[];
  now: Date; acceptHours: number;
  whatsapp?: { waId: string; name: string | null; lastInboundAt: Date | null; lastPreview: string | null }[];
}): Attention[] {
  const { orders, invoices, pos, llProducts, now, acceptHours, whatsapp = [] } = input;
  const A: Attention[] = [];
  const left = (d: Date) => d.getTime() - now.getTime();
  for (const o of orders) {
    const base = { ref: o.name, orderId: o.id, sortAt: o.shipBy };
    if (o.stage === 'NEW') A.push({ ...base, sev: 'hot', kind: 'send', title: 'New order: check and send to foundry', detail: `${o.customerName} · ${o.lines.map((l) => l.title).join(', ')} · ships ${day(o.shipBy)}` });
    if (o.openQuestion) A.push({ ...base, sev: 'hot', kind: 'question', title: 'Foundry has a question', detail: `“${o.openQuestion}”` });
    if (o.stage === 'SENT' && o.sentAt && acceptDeadline(o.sentAt, acceptHours) < now) A.push({ ...base, sev: 'bad', kind: 'not-accepted', title: `Not accepted after ${acceptHours} h`, detail: o.customerName });
    if (isOpen(o.stage) && o.stage !== 'NEW' && o.stage !== 'SENT' && left(o.shipBy) < 0) A.push({ ...base, sev: 'bad', kind: 'late', title: `Late by ${duration(left(o.shipBy))}: still ${STAGE_LABEL[o.stage].toLowerCase()}`, detail: `${o.customerName} · ${o.city ?? ''}` });
    const proofReady = o.fileKinds.includes('PHOTO_PACKED') && o.fileKinds.includes('PHOTO_PRODUCT');
    if (o.stage === 'PACKED' && !o.proofApprovedAt && proofReady) A.push({ ...base, sev: 'warn', kind: 'proof', title: 'Proof photos ready to approve', detail: o.customerName });
    const custom = o.lines.find((l) => l.customText);
    if (custom && isOpen(o.stage) && ['ACCEPTED', 'MANUFACTURING', 'PACKING'].includes(o.stage) && !o.foundryCustomChecked && left(o.shipBy) >= 0 && left(o.shipBy) < 48 * HOUR)
      A.push({ ...base, sev: 'warn', kind: 'custom-unchecked', title: 'Customisation not confirmed yet', detail: `Ships in ${duration(left(o.shipBy))} · “${custom.customText}”` });
    if (o.shopifySyncError && o.stage === 'SHIPPED' && !o.shopifyFulfillmentId) A.push({ ...base, sev: 'bad', kind: 'tracking-failed', title: 'Tracking did not reach Shopify', detail: o.shopifySyncError });
    if (o.stage === 'SHIPPED' && o.shopifyFulfillmentId && o.trackingEmailStatus === 'no_email') A.push({ ...base, sev: 'warn', kind: 'customer-not-emailed', title: 'Customer did not get a tracking email', detail: `No email address on the Shopify order · ${o.trackingCompany ?? ''} ${o.trackingNumber ?? ''}${o.phone ? ` · send it to ${o.phone}` : ''}` });
  }
  const part = (i: InvoiceRow) => (i.paidAmountCents ? ` · ${money(i.paidAmountCents)} of ${money(i.amountCents)} already paid` : '');
  for (const i of invoices) {
    const base = { ref: i.number, invoiceId: i.id, sortAt: i.dueAt, supplier: i.supplier, supplierLabel: i.supplierLabel, orderId: i.orderId ?? undefined };
    // The supplier tag and invoice number are shown beside the title, so the title only says what's wrong.
    if (!i.paidAt && i.dueAt < now) A.push({ ...base, sev: 'bad', kind: 'invoice-overdue', title: `Overdue · ${money(stillOwed(i))}`, detail: `Was due ${duration(left(i.dueAt))} ago${part(i)}` });
    else if (!i.paidAt) A.push({ ...base, sev: 'mute', kind: 'invoice-due', title: `Unpaid · ${money(stillOwed(i))}`, detail: `Due ${day(i.dueAt)} (in ${duration(left(i.dueAt))})${part(i)}` });
    else if (!i.pop) A.push({ ...base, sortAt: undefined, sev: 'mute', kind: 'pop-missing', title: 'Paid · proof of payment missing', detail: 'Upload the POP for the audit trail' });
  }
  for (const p of pos) {
    if (p.status !== 'DELIVERED' && p.status !== 'CANCELLED' && p.expectedAt && p.expectedAt < now)
      A.push({ sev: 'warn', kind: 'po-late', ref: p.number, poId: p.id, supplier: 'LL', title: 'Delivery from LL is late', detail: p.lines.map((l) => `${l.quantity} × ${l.product.name}`).join(', ') });
  }
  for (const x of llProducts) {
    if (x.active && x.available + x.onOrder < x.reorderLevel)
      A.push({ sev: 'warn', kind: 'low-stock', ref: x.sku, productId: x.id, supplier: 'LL', title: `Low stock · ${x.name}`, detail: `${x.available} available · reorder level ${x.reorderLevel}` });
  }
  for (const w of whatsapp) {
    // Customers waiting for a reply; WhatsApp only allows free replies for 24 hours after their message.
    const left = w.lastInboundAt ? 24 * HOUR - (now.getTime() - w.lastInboundAt.getTime()) : -1;
    A.push({ sev: left > 0 && left < 4 * HOUR ? 'bad' : 'hot', kind: 'whatsapp', ref: w.name || `+${w.waId}`, href: `/hq/whatsapp?c=${w.waId}`, sortAt: w.lastInboundAt ?? undefined,
      title: 'WhatsApp waiting for a reply', detail: `“${(w.lastPreview ?? '').slice(0, 90)}”${left > 0 ? ` · reply window closes in ${duration(left)}` : ' · reply window closed (template only)'}` });
  }
  const rank = { bad: 0, hot: 1, warn: 2, mute: 3 };
    const at = (a: Attention) => a.sortAt?.getTime() ?? Number.MAX_SAFE_INTEGER; // undated items last
  return A.sort((a, b) => rank[a.sev] - rank[b.sev] || at(a) - at(b));
}
