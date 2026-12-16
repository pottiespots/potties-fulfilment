// Stock control: compare the dashboard's stock with Shopify's (pure, no database).
// Shopify's "inventoryQuantity" is what it can still sell: on hand minus units committed to unfulfilled
// orders. The dashboard's comparable figure is "available" = on hand − reserved for open orders.

export type ShopifyVariant = { sku: string; title: string; available: number | null; tracked: boolean; status: string };
export type StockItem = { id: string; sku: string; name: string; available: number; forSale: boolean; madeToOrder?: boolean };
export type ShopifyCheck =
  | { state: 'match'; shopify: number }
  | { state: 'differs'; shopify: number; diff: number } // diff = dashboard − Shopify
  | { state: 'not_tracked' } // Shopify doesn't count this product's stock
  | { state: 'missing' } // SKU not found in Shopify
  | { state: 'not_for_sale' } // held but not sold, so not expected in Shopify
  | { state: 'made_to_order' }; // cast per order: no stock kept, Shopify's count means nothing here

export const normSku = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();

export function checkAgainstShopify(item: StockItem, bySku: Map<string, ShopifyVariant[]>): ShopifyCheck {
  if (item.madeToOrder && item.forSale) return { state: 'made_to_order' };
  if (!item.forSale) return { state: 'not_for_sale' };
  const v = bySku.get(normSku(item.sku));
  if (!v?.length) return { state: 'missing' };
  const counted = v.filter((x) => x.tracked && x.available !== null);
  if (!counted.length) return { state: 'not_tracked' };
  // The same SKU on several variants (e.g. a bundle) shares stock in practice; use the largest figure.
  const shopify = Math.max(...counted.map((x) => x.available as number));
  const diff = item.available - shopify;
  return diff === 0 ? { state: 'match', shopify } : { state: 'differs', shopify, diff };
}

export function indexShopify(variants: ShopifyVariant[]) {
  const m = new Map<string, ShopifyVariant[]>();
  for (const v of variants) { const k = normSku(v.sku); if (k) m.set(k, [...(m.get(k) ?? []), v]); }
  return m;
}

/** Shopify products with a SKU the dashboard doesn't know yet (so they can be added in one click). */
export function shopifyOnly(variants: ShopifyVariant[], items: { sku: string }[]) {
  const known = new Set(items.map((i) => normSku(i.sku)));
  const seen = new Set<string>();
  return variants.filter((v) => { const k = normSku(v.sku); if (!k || known.has(k) || seen.has(k)) return false; seen.add(k); return true; });
}

/** A sensible category for a new product from its Shopify title. */
export function guessCategory(title: string): 'pot' | 'cover' | 'accessory' | 'other' {
  const t = title.toLowerCase();
  if (/cover|bag|sleeve|pouch|case/.test(t)) return 'cover';
  if (/potjie|pot\b|no\.?\s*\d|dutch oven|skillet|pan\b/.test(t)) return 'pot';
  if (/lid|lifter|stand|trivet|glove|brush|oil|spatula|hook|tripod/.test(t)) return 'accessory';
  return 'other';
}

/**
 * Real stock figures for one product.
 * Kept in stock (bags, covers, held pots): available = on hand − reserved for open orders.
 * Made to order (pots): orders don't take from stock; they are cast. On hand is only spare finished pots.
 */
export function stockFigures(p: { onHand: number; madeToOrder: boolean; forSale: boolean }, openOrderQty: number) {
  if (p.madeToOrder && p.forSale) return { reserved: 0, toMake: openOrderQty, available: p.onHand };
  return { reserved: openOrderQty, toMake: 0, available: p.onHand - openOrderQty };
}

/** How much stock a shipped order takes off each kept-in-stock product (made-to-order ones are skipped). */
export function shipmentTakes(lines: { sku: string | null; quantity: number }[], products: { id: string; sku: string; madeToOrder: boolean; forSale: boolean }[]) {
  const bySku = new Map(products.map((p) => [normSku(p.sku), p]));
  const take = new Map<string, number>();
  for (const l of lines) {
    const p = bySku.get(normSku(l.sku));
    if (!p || (p.madeToOrder && p.forSale) || l.quantity <= 0) continue;
    take.set(p.id, (take.get(p.id) ?? 0) + l.quantity);
  }
  return take;
}
