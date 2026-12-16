import { describe, expect, it } from 'vitest';
import { checkAgainstShopify, guessCategory, indexShopify, shipmentTakes, shopifyOnly, stockFigures, type ShopifyVariant } from './stock-core';

const v = (sku: string, available: number | null, p: Partial<ShopifyVariant> = {}): ShopifyVariant => ({ sku, title: sku, available, tracked: true, status: 'ACTIVE', ...p });
const item = (sku: string, available: number, forSale = true) => ({ id: sku, sku, name: sku, available, forSale });

describe('checkAgainstShopify', () => {
  const idx = indexShopify([v('POT-2', 5), v('pot-3 ', 4), v('BAG', null, { tracked: false })]);
  it('matches when available equals Shopify', () => expect(checkAgainstShopify(item('POT-2', 5), idx)).toEqual({ state: 'match', shopify: 5 }));
  it('reports the difference (dashboard minus Shopify), ignoring SKU case and spaces', () =>
    expect(checkAgainstShopify(item('POT-3', 6), idx)).toEqual({ state: 'differs', shopify: 4, diff: 2 }));
  it('notes when Shopify does not track stock', () => expect(checkAgainstShopify(item('BAG', 3), idx)).toEqual({ state: 'not_tracked' }));
  it('flags a for-sale SKU that Shopify does not have', () => expect(checkAgainstShopify(item('POT-9', 1), idx)).toEqual({ state: 'missing' }));
  it('does not expect not-for-sale stock (e.g. Prosport duplicates) in Shopify', () =>
    expect(checkAgainstShopify(item('PROSPORT-1', 12, false), idx)).toEqual({ state: 'not_for_sale' }));
});

describe('shopifyOnly', () => {
  it('lists Shopify SKUs the dashboard does not know, once each', () => {
    const list = shopifyOnly([v('POT-2', 5), v('COVER-2', 3), v('COVER-2', 3), v('', 1)], [{ sku: 'pot-2' }]);
    expect(list.map((x) => x.sku)).toEqual(['COVER-2']);
  });
});

describe('guessCategory', () => {
  it('sorts Shopify titles into categories', () => {
    expect(guessCategory('No. 3 Potjie Pot')).toBe('pot');
    expect(guessCategory('Canvas potjie cover')).toBe('cover');
    expect(guessCategory('Lid lifter')).toBe('accessory');
    expect(guessCategory('Gift card')).toBe('other');
  });
});

describe('made to order', () => {
  const idx = indexShopify([{ sku: 'POT-2', title: 'No 2', available: 37, tracked: true, status: 'ACTIVE' }]);
  it('never compares a made-to-order pot with Shopify', () =>
    expect(checkAgainstShopify({ id: 'a', sku: 'POT-2', name: 'x', available: 0, forSale: true, madeToOrder: true }, idx)).toEqual({ state: 'made_to_order' }));
  it('orders for a made-to-order pot are to cast, not taken from stock', () =>
    expect(stockFigures({ onHand: 0, madeToOrder: true, forSale: true }, 3)).toEqual({ reserved: 0, toMake: 3, available: 0 }));
  it('kept stock is reserved by open orders', () =>
    expect(stockFigures({ onHand: 10, madeToOrder: false, forSale: true }, 3)).toEqual({ reserved: 3, toMake: 0, available: 7 }));
  it('a shipped order takes bags off stock but not made-to-order pots', () => {
    const t = shipmentTakes([{ sku: 'pot-2', quantity: 1 }, { sku: 'BAG', quantity: 2 }, { sku: 'BAG', quantity: 1 }, { sku: null, quantity: 1 }],
      [{ id: 'p', sku: 'POT-2', madeToOrder: true, forSale: true }, { id: 'b', sku: 'BAG', madeToOrder: false, forSale: true }]);
    expect([...t]).toEqual([['b', 3]]);
  });
});
