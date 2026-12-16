import { describe, expect, it } from 'vitest';
import { checkAgainstShopify, guessCategory, indexShopify, shopifyOnly, type ShopifyVariant } from './stock-core';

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
