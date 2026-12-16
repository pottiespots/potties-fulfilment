'use server';
// Stock control actions (HQ only).
import { revalidatePath } from 'next/cache';
import { and, eq, gt } from 'drizzle-orm';
import { getUser, actorLabel } from '@/lib/auth';
import { db, schema } from '@/lib/db';
import { allocatedBySku } from '@/lib/data';
import { shopifyStock } from '@/lib/stock';
import { checkAgainstShopify, indexShopify } from '@/lib/stock-core';
import type { Res } from './orders';

async function requireHQ() {
  const u = await getUser();
  if (!u || u.role !== 'HQ') throw new Error('Not allowed');
  return u;
}
const done = (msg: string): Res => { revalidatePath('/hq/stock'); revalidatePath('/hq/ll'); return { ok: msg }; };

/** Name, category, for sale, where it is kept, cost and a note. */
export async function saveProductDetails(id: string, _p: Res, fd: FormData): Promise<Res> {
  await requireHQ();
  const name = String(fd.get('name') ?? '').trim();
  if (!name) return { error: 'Enter a name.' };
  const cat = String(fd.get('category') ?? 'pot');
  const sup = String(fd.get('supplier') ?? 'FOUNDRY');
  const cost = String(fd.get('unitCost') ?? '').replace(/[^\d.]/g, '');
  await db.update(schema.products).set({
    name, category: ['pot', 'cover', 'accessory', 'other'].includes(cat) ? cat : 'other',
    supplier: sup === 'LL' ? 'LL' : sup === 'OTHER' ? 'OTHER' : 'FOUNDRY',
    forSale: fd.get('forSale') === 'yes', madeToOrder: fd.get('stockType') === 'mto', location: String(fd.get('location') ?? '').trim() || null,
    note: String(fd.get('note') ?? '').trim() || null,
    ...(cost ? { unitCostCents: Math.round(Number(cost) * 100) } : {}),
  }).where(eq(schema.products.id, id));
  return done('Details saved');
}

/** Sets the dashboard's on-hand count so its "available" equals Shopify's. */
export async function matchShopifyCount(id: string): Promise<Res> {
  const u = await requireHQ();
  const [p] = await db.select().from(schema.products).where(eq(schema.products.id, id));
  if (!p) return { error: 'Product not found.' };
  const shop = await shopifyStock(true);
  if (shop.error) return { error: shop.error };
  if (p.madeToOrder) return { error: 'This product is made to order, so it has no stock to match with Shopify.' };
  const allocated = (await allocatedBySku()).get(p.sku) ?? 0;
  const c = checkAgainstShopify({ id, sku: p.sku, name: p.name, available: p.onHand - allocated, forSale: p.forSale }, indexShopify(shop.list));
  if (c.state === 'match') return done('Already matches Shopify');
  if (c.state !== 'differs') return { error: 'Shopify has no stock count for this SKU.' };
  const onHand = Math.max(0, c.shopify + allocated);
  await db.update(schema.products).set({ onHand }).where(eq(schema.products.id, id));
  await db.insert(schema.stockMoves).values({ productId: id, delta: onHand - p.onHand, onHandAfter: onHand, reason: 'Matched to Shopify', by: actorLabel(u) });
  return done(`${p.name}: on hand set to ${onHand} (Shopify ${c.shopify} available + ${allocated} for orders)`);
}

/** Hides a product from the stock list (history is kept). Adding the same SKU again brings it back. */
export async function hideProduct(id: string): Promise<Res> {
  await requireHQ();
  await db.update(schema.products).set({ active: false }).where(eq(schema.products.id, id));
  return done('Removed from the stock list');
}

export async function refreshShopifyStock(): Promise<Res> {
  await requireHQ();
  const r = await shopifyStock(true);
  revalidatePath('/hq/stock');
  return r.error ? { error: r.error } : { ok: `Shopify stock read: ${r.list.length} variants` };
}

/** Made-to-order pots keep no stock: set their on-hand to 0 (each change is logged). */
export async function clearMadeToOrderStock(): Promise<Res> {
  const u = await requireHQ();
  const rows = await db.select().from(schema.products)
    .where(and(eq(schema.products.active, true), eq(schema.products.madeToOrder, true), eq(schema.products.forSale, true), gt(schema.products.onHand, 0)));
  for (const p of rows) {
    await db.update(schema.products).set({ onHand: 0 }).where(eq(schema.products.id, p.id));
    await db.insert(schema.stockMoves).values({ productId: p.id, delta: -p.onHand, onHandAfter: 0, reason: 'Made to order: no stock kept', by: actorLabel(u) });
  }
  return done(rows.length ? `${rows.length} made-to-order product(s) set to 0 on hand` : 'Nothing to clear');
}
