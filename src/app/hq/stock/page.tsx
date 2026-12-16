import Link from 'next/link';
import { requireRole } from '@/lib/auth';
import { CATEGORIES, loadStock, recentMoves, type StockRow } from '@/lib/stock';
import { guessCategory } from '@/lib/stock-core';
import { money } from '@/lib/rules';
import { dayTime, time } from '@/lib/format';
import { Pill, Tile } from '@/components/ui';
import { ActButton, ActForm, FilterBox, Submit } from '@/components/client';
import { createProduct, saveProduct } from '@/app/actions/hq';
import { clearMadeToOrderStock, hideProduct, matchShopifyCount, refreshShopifyStock, saveProductDetails } from '@/app/actions/stock';

export const metadata = { title: 'Stock · Potties' };

const isMto = (r: StockRow) => r.madeToOrder && r.forSale;
type Filter = [string, string, (r: StockRow) => boolean];
const FILTERS: Filter[] = [
  ['all', 'All', () => true],
  ...CATEGORIES.map(([k, l]): Filter => [k, l, (r) => r.category === k]),
  ['notforsale', 'Not for sale', (r) => !r.forSale],
  ['mto', 'Made to order', (r) => isMto(r)],
  ['differs', 'Differs from Shopify', (r) => r.shopify?.state === 'differs' || r.shopify?.state === 'missing'],
  ['low', 'Low or out', (r) => r.forSale && !isMto(r) && r.available < Math.max(1, r.reorderLevel)],
];
const REASONS = ['Stock take', 'Received', 'Sold outside Shopify', 'Damaged', 'Correction'];
const byKey = (k: string) => FILTERS.find(([x]) => x === k)![2];

function status(r: StockRow) {
  if (!r.forSale) return <Pill tone="mute">Not for sale</Pill>;
  if (isMto(r)) return <Pill>Made to order</Pill>;
  if (r.available <= 0) return <Pill tone="bad">Out</Pill>;
  if (r.available < r.reorderLevel) return <Pill tone="warn">Low</Pill>;
  return <Pill tone="ok">OK</Pill>;
}

function ShopifyCell({ r }: { r: StockRow }) {
  const s = r.shopify;
  if (!s) return <span className="sub2">{isMto(r) ? 'Not compared' : '—'}</span>;
  if (s.state === 'match') return <Pill tone="ok">✓ {s.shopify}</Pill>;
  if (s.state === 'not_for_sale') return <span className="sub2">Not sold</span>;
  if (s.state === 'made_to_order') return <span className="sub2">Not compared (made to order)</span>;
  if (s.state === 'not_tracked') return <span className="sub2">Not counted in Shopify</span>;
  if (s.state === 'missing') return <Pill tone="warn">Not in Shopify</Pill>;
  return (
    <div>
      <Pill tone="bad">Shopify {s.shopify} ({s.diff > 0 ? '+' : ''}{s.diff})</Pill>
      <div style={{ marginTop: 4 }}>
        <ActButton className="btn ghost sm" action={matchShopifyCount.bind(null, r.id)}
          confirm={`Set ${r.name} on hand to ${s.shopify + r.allocated}, so available matches Shopify (${s.shopify})? Only do this if Shopify is right.`}>Use Shopify count</ActButton>
      </div>
    </div>
  );
}

export default async function Stock({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireRole('HQ');
  const sp = await searchParams;
  const f = FILTERS.find(([k]) => k === sp.f) ?? FILTERS[0];
  const [{ rows, shopify, missingInDashboard }, moves] = await Promise.all([loadStock(), recentMoves(25)]);
  const list = rows.filter(f[2]);
  const units = rows.reduce((s, r) => s + r.onHand, 0);
  const value = rows.reduce((s, r) => s + r.value, 0);
  const notForSale = rows.filter((r) => !r.forSale).reduce((s, r) => s + r.onHand, 0);
  const differs = rows.filter(byKey('differs')).length;
  const mtoWithStock = rows.filter((r) => isMto(r) && r.onHand > 0);
  const low = rows.filter(byKey('low')).length;
  const scopeHint = !!shopify.error && /permission|read_products|read_inventory|access/i.test(shopify.error);
  const href = (k: string) => (k === 'all' ? '/hq/stock' : `/hq/stock?f=${k}`);

  const row = (r: StockRow) => {
    const fid = `p-${r.id}`;
    return (
      <tr key={r.id} data-search={`${r.name} ${r.sku} ${r.location ?? ''} ${r.note ?? ''}`} className={r.shopify?.state === 'differs' ? 'r-late' : ''}>
        <td>
          <b>{r.name}</b>{!r.forSale && <> <Pill tone="mute">Not for sale</Pill></>}
          {(r.location || r.note) && <><br /><span className="sub2">{[r.location, r.note].filter(Boolean).join(' · ')}</span></>}
          <details className="more">
            <summary className="sub2">Edit details</summary>
            <ActForm action={saveProductDetails.bind(null, r.id)}>
              <div className="grid2" style={{ marginTop: 6 }}>
                <label className="field">Name<input name="name" defaultValue={r.name} /></label>
                <label className="field">Category<select name="category" defaultValue={r.category}>{CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
                <label className="field">Sold on Shopify?<select name="forSale" defaultValue={r.forSale ? 'yes' : 'no'}><option value="yes">Yes</option><option value="no">No, held stock only</option></select></label>
                <label className="field">Stock type<select name="stockType" defaultValue={r.madeToOrder ? 'mto' : 'stock'}><option value="stock">Kept in stock (counted)</option><option value="mto">Made to order (no stock)</option></select></label>
                <label className="field">Made by<select name="supplier" defaultValue={r.supplier}><option value="FOUNDRY">Foundry</option><option value="LL">LL Manufacturing</option><option value="OTHER">Other</option></select></label>
                <label className="field">Kept at<input name="location" defaultValue={r.location ?? ''} placeholder="Foundry, HQ…" /></label>
                <label className="field">Unit cost (R)<input name="unitCost" defaultValue={(r.unitCostCents / 100).toFixed(2)} /></label>
              </div>
              <label className="field">Note<input name="note" defaultValue={r.note ?? ''} placeholder="e.g. Duplicate set from the Prosport order mix-up" /></label>
              <div className="btns"><Submit className="btn ghost sm">Save details</Submit>
                <ActButton className="btn ghost sm" action={hideProduct.bind(null, r.id)} confirm={`Remove ${r.name} from the stock list? Its history is kept.`}>Remove from list</ActButton></div>
            </ActForm>
          </details>
        </td>
        <td className="mono">{r.sku}</td>
        <td className="r"><input form={fid} name="onHand" type="number" min={0} className="qty" defaultValue={r.onHand} aria-label={`On hand ${r.name}`} /></td>
        <td className="r">{r.category === 'pot' && !isMto(r)
          ? <input form={fid} name="inProduction" type="number" min={0} className="qty" defaultValue={r.inProduction} aria-label={`Being cast ${r.name}`} title="Being cast at the foundry" />
          : <span className="num">{r.onOrder || '—'}</span>}</td>
        <td className="r num">{isMto(r) ? (r.toMake ? <span title="Open orders, cast per order">{r.toMake} to cast</span> : '—') : (r.allocated || '—')}</td>
        <td className="r num"><b>{r.available}</b></td>
        <td><ShopifyCell r={r} /></td>
        <td>{status(r)}</td>
        <td className="r">
          <ActForm action={saveProduct.bind(null, r.id)} className="inline" id={fid}>
            <div className="btns" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
              <select name="reason" aria-label={`Reason for change ${r.name}`} className="search" style={{ width: 'auto' }}>{REASONS.map((x) => <option key={x}>{x}</option>)}</select>
              <Submit className="btn ghost sm">Save</Submit>
            </div>
          </ActForm>
        </td>
      </tr>
    );
  };
  const head = <thead><tr><th>Product</th><th>SKU</th><th className="r">On hand</th><th className="r" title="Pots: being cast. Others: on order from LL">Coming</th><th className="r">For orders</th><th className="r">Available</th><th>Shopify</th><th>Status</th><th /></tr></thead>;

  return (
    <main className="page" id="stock">
      <div className="toolbar">
        <h2>Stock</h2>
        <span className="sub2">{shopify.at ? `Shopify checked ${time(shopify.at)}` : 'Shopify not checked yet'}</span>
        <ActButton className="btn ghost sm" action={refreshShopifyStock}>Check Shopify again</ActButton>
        <div className="spacer" />
        <FilterBox target="#stock" placeholder="Search name, SKU, note" />
      </div>
      {shopify.error && <div className="flash err">
        Could not read Shopify’s stock: {shopify.error}
        {scopeHint && <> In Shopify’s Dev Dashboard, open the Potties Order Desk app → Versions, add <b>read_products</b> and <b>read_inventory</b> to the scopes, release the version and approve it in the store.</>}
      </div>}

      {mtoWithStock.length > 0 && <div className="flash warn">
        {mtoWithStock.length} made-to-order pot{mtoWithStock.length > 1 ? 's still show' : ' still shows'} stock on hand ({mtoWithStock.map((r) => `${r.name}: ${r.onHand}`).join(', ')}). Pots are cast per order, so normally there is none.
        If these numbers came from Shopify, set them to 0. Real spare pots (like the Prosport set) belong on their own line, marked “not for sale”.
        <div className="btns" style={{ marginTop: 6 }}><ActButton className="btn ghost sm" action={clearMadeToOrderStock} confirm="Set on hand to 0 for every made-to-order pot? Each change is logged.">Set made-to-order pots to 0</ActButton></div>
      </div>}

      <div className="ftiles">
        <Tile v={units} l="Units on hand" s={`${rows.length} products`} />
        <Tile v={money(value)} l="Stock value" s="at unit cost" />
        <Tile v={notForSale} l="Held, not for sale" s="e.g. Prosport duplicates" href={href('notforsale')} active={f[0] === 'notforsale'} />
        <Tile v={differs} l="Differ from Shopify" tone={differs ? 'bad' : ''} href={href('differs')} active={f[0] === 'differs'} />
        <Tile v={low} l="Low or out" tone={low ? 'warn' : ''} href={href('low')} active={f[0] === 'low'} />
      </div>

      <div className="toolbar">
        {FILTERS.map(([k, l]) => <Link key={k} className="chip" aria-current={f[0] === k ? 'page' : undefined} href={href(k)} style={{ textDecoration: 'none' }}>{l}</Link>)}
      </div>

      {f[0] === 'all'
        ? CATEGORIES.map(([k, l]) => {
          const g = list.filter((r) => r.category === k);
          if (!g.length) return null;
          return (
            <section key={k} style={{ marginBottom: 18 }}>
              <h3 className="h3">{l} <span className="sub2">{g.reduce((s, r) => s + r.onHand, 0)} on hand</span></h3>
              <div className="tbl-wrap"><table>{head}<tbody>{g.map(row)}</tbody></table></div>
            </section>
          );
        })
        : <div className="tbl-wrap"><table>{head}<tbody>{list.map(row)}{!list.length && <tr><td colSpan={9} className="sub2">Nothing here.</td></tr>}</tbody></table></div>}
      {!rows.length && <p className="sub2">No products yet. Add them below, or straight from Shopify.</p>}
      <p className="sub2"><b>On hand</b> = what is physically there. Pots are <b>made to order</b>: orders are cast, not taken from stock, so they are not compared with Shopify. For kept stock (bags, covers) <b>available</b> = on hand − reserved for open orders, and it comes off on hand when the order ships. Every change is logged with a reason.</p>

      {missingInDashboard.length > 0 && (
        <section className="sec" style={{ marginTop: 16 }}>
          <h4>In Shopify, not on this list ({missingInDashboard.length})</h4>
          <p className="sub2" style={{ marginTop: 0 }}>Add them so all stock is counted in one place. Bags and other kept stock start with Shopify’s count; pots are added as made to order with no stock.</p>
          <div className="tbl-wrap"><table>
            <thead><tr><th>Shopify product</th><th>SKU</th><th className="r">Shopify available</th><th /></tr></thead>
            <tbody>{missingInDashboard.map((v) => {
              const cat = guessCategory(v.title);
              return (
                <tr key={v.sku}>
                  <td>{v.title}{v.status !== 'ACTIVE' && <> <Pill tone="mute">{v.status.toLowerCase()}</Pill></>}</td>
                  <td className="mono">{v.sku}</td>
                  <td className="r num">{v.tracked && v.available !== null ? v.available : <span className="sub2">not counted</span>}</td>
                  <td className="r">
                    <ActForm action={createProduct} className="inline">
                      <input type="hidden" name="name" value={v.title} /><input type="hidden" name="sku" value={v.sku} />
                      <input type="hidden" name="category" value={cat} />
                      <input type="hidden" name="supplier" value={cat === 'cover' ? 'LL' : cat === 'pot' ? 'FOUNDRY' : 'OTHER'} />
                      <input type="hidden" name="stockType" value={cat === 'pot' ? 'mto' : 'stock'} />
                      <input type="hidden" name="onHand" value={cat !== 'pot' && v.tracked && v.available !== null ? Math.max(0, v.available) : 0} />
                      <Submit className="btn ghost sm">Add</Submit>
                    </ActForm>
                  </td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </section>
      )}

      <details className="more" style={{ marginTop: 16 }} open={!rows.length}>
        <summary>Add a product (also for stock you don’t sell yet)</summary>
        <ActForm action={createProduct} resetOnOk>
          <div className="grid3" style={{ marginTop: 8 }}>
            <label className="field">Name<input name="name" placeholder="e.g. No. 4 Potjie (Prosport set)" /></label>
            <label className="field">SKU (same as Shopify, or your own)<input name="sku" /></label>
            <label className="field">Category<select name="category" defaultValue="pot">{CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="field">Sold on Shopify?<select name="forSale" defaultValue="yes"><option value="yes">Yes</option><option value="no">No, held stock only</option></select></label>
            <label className="field">Stock type<select name="stockType" defaultValue="stock"><option value="stock">Kept in stock (counted)</option><option value="mto">Made to order (no stock)</option></select></label>
            <label className="field">Made by<select name="supplier" defaultValue="FOUNDRY"><option value="FOUNDRY">Foundry</option><option value="LL">LL Manufacturing</option><option value="OTHER">Other</option></select></label>
            <label className="field">On hand now<input name="onHand" type="number" min={0} defaultValue={0} /></label>
            <label className="field">Kept at<input name="location" placeholder="Foundry, HQ…" /></label>
            <label className="field">Unit cost (R)<input name="unitCost" /></label>
            <label className="field">Reorder level<input name="reorderLevel" type="number" defaultValue={0} /></label>
          </div>
          <label className="field">Note<input name="note" placeholder="e.g. Duplicate set from the Prosport order mix-up" /></label>
          <div className="btns" style={{ marginTop: 8 }}><Submit>Add product</Submit></div>
        </ActForm>
      </details>

      <details className="more" style={{ marginTop: 12 }}>
        <summary>Recent stock changes</summary>
        <div className="tbl-wrap" style={{ marginTop: 8 }}><table>
          <thead><tr><th>When</th><th>Product</th><th className="r">Change</th><th className="r">On hand after</th><th>Why</th><th>By</th></tr></thead>
          <tbody>{moves.map(({ m, name, sku }) => (
            <tr key={m.id}><td>{dayTime(m.createdAt)}</td><td>{name} <span className="sub2 mono">{sku}</span></td>
              <td className="r num">{m.delta > 0 ? `+${m.delta}` : m.delta}</td><td className="r num">{m.onHandAfter}</td><td>{m.reason}</td><td>{m.by}</td></tr>
          ))}{!moves.length && <tr><td colSpan={6} className="sub2">No changes recorded yet.</td></tr>}</tbody>
        </table></div>
      </details>
    </main>
  );
}
