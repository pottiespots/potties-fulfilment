import 'server-only';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db, schema } from './db';
import { allocatedBySku, purchaseOrdersFull } from './data';
import { gql, shopifyConfigured } from './shopify';
import { checkAgainstShopify, indexShopify, shipmentTakes, shopifyOnly, stockFigures, type ShopifyCheck, type ShopifyVariant } from './stock-core';
import type { Product } from './db/schema';

export const CATEGORIES: [string, string][] = [['pot', 'Pots'], ['cover', 'Covers & bags'], ['accessory', 'Accessories'], ['other', 'Other']];

// Shopify's stock per SKU. Needs the read_products and read_inventory permissions on the Shopify app.
let cache: { at: number; list: ShopifyVariant[] } | null = null;
export async function shopifyStock(force = false): Promise<{ list: ShopifyVariant[]; error: string | null; at: Date | null }> {
  if (!shopifyConfigured()) return { list: [], error: 'Shopify is not connected.', at: null };
  if (!force && cache && Date.now() - cache.at < 5 * 60e3) return { list: cache.list, error: null, at: new Date(cache.at) };
  type R = { productVariants: { nodes: { sku: string | null; displayName: string; inventoryQuantity: number | null; inventoryItem: { tracked: boolean } | null; product: { status: string } }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } };
  const list: ShopifyVariant[] = [];
  try {
    let after: string | null = null;
    for (let page = 0; page < 20; page++) {
      const r: R = await gql<R>(`query($after: String) { productVariants(first: 250, after: $after) {
        nodes { sku displayName inventoryQuantity inventoryItem { tracked } product { status } }
        pageInfo { hasNextPage endCursor } } }`, { after });
      for (const n of r.productVariants.nodes) {
        if (n.product.status === 'ARCHIVED') continue;
        list.push({ sku: n.sku ?? '', title: n.displayName, available: n.inventoryQuantity, tracked: !!n.inventoryItem?.tracked, status: n.product.status });
      }
      if (!r.productVariants.pageInfo.hasNextPage) break;
      after = r.productVariants.pageInfo.endCursor;
    }
  } catch (e) {
    return { list: cache?.list ?? [], error: (e as Error).message, at: cache ? new Date(cache.at) : null };
  }
  cache = { at: Date.now(), list };
  return { list, error: null, at: new Date(cache.at) };
}

export type StockRow = Product & { allocated: number; toMake: number; available: number; onOrder: number; value: number; shopify: ShopifyCheck | null };

/** Every product with live figures and the Shopify comparison. */
export async function loadStock(opts: { refreshShopify?: boolean } = {}) {
  const [prods, alloc, pos, shop] = await Promise.all([
    db.select().from(schema.products).where(eq(schema.products.active, true)).orderBy(asc(schema.products.name)),
    allocatedBySku(),
    purchaseOrdersFull(),
    shopifyStock(opts.refreshShopify),
  ]);
  const idx = indexShopify(shop.list);
  const haveShopify = shop.list.length > 0;
  const rows: StockRow[] = prods.map((p) => {
    const f = stockFigures(p, alloc.get(p.sku) ?? 0);
    const onOrder = pos.filter((po) => po.status === 'ORDERED' || po.status === 'IN_PRODUCTION')
      .reduce((s, po) => s + po.lines.filter((l) => l.productId === p.id).reduce((a, l) => a + l.quantity, 0), 0);
    return { ...p, allocated: f.reserved, toMake: f.toMake, available: f.available, onOrder, value: p.onHand * p.unitCostCents,
      shopify: haveShopify ? checkAgainstShopify({ id: p.id, sku: p.sku, name: p.name, available: f.available, forSale: p.forSale, madeToOrder: p.madeToOrder }, idx) : null };
  });
  return { rows, shopify: shop, missingInDashboard: haveShopify ? shopifyOnly(shop.list, prods) : [] };
}

export async function recentMoves(limit = 30) {
  return db.select({ m: schema.stockMoves, name: schema.products.name, sku: schema.products.sku })
    .from(schema.stockMoves).innerJoin(schema.products, eq(schema.stockMoves.productId, schema.products.id))
    .orderBy(desc(schema.stockMoves.createdAt)).limit(limit);
}

/** When an order ships, take its kept-in-stock items (bags, covers…) off on-hand and log it. Pots made to order are skipped. */
export async function takeStockForShipment(orderId: string, orderName: string, by: string) {
  const lines = await db.select({ sku: schema.lineItems.sku, quantity: schema.lineItems.quantity }).from(schema.lineItems).where(eq(schema.lineItems.orderId, orderId));
  const skus = [...new Set(lines.map((l) => (l.sku ?? '').trim().toUpperCase()).filter(Boolean))];
  if (!skus.length) return;
  const prods = await db.select().from(schema.products).where(and(eq(schema.products.active, true), inArray(sql`upper(${schema.products.sku})`, skus)));
  for (const [productId, qty] of shipmentTakes(lines, prods)) {
    const [p] = await db.update(schema.products).set({ onHand: sql`greatest(0, ${schema.products.onHand} - ${qty})` })
      .where(eq(schema.products.id, productId)).returning({ onHand: schema.products.onHand });
    if (p) await db.insert(schema.stockMoves).values({ productId, delta: -qty, onHandAfter: p.onHand, reason: `Shipped ${orderName}`, by });
  }
}
