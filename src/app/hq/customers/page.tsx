import Link from 'next/link';
import { requireRole } from '@/lib/auth';
import { customerHref, loadCustomers, matchesCustomer, type Customer } from '@/lib/crm';
import { STAGE_LABEL } from '@/lib/rules';
import { day } from '@/lib/format';
import { Pill } from '@/components/ui';
import type { Stage } from '@/lib/db/schema';

export const metadata = { title: 'Customers · Potties' };

const FILTERS: [string, string, (c: Customer) => boolean][] = [
  ['all', 'All', () => true],
  ['waiting', 'Waiting for reply', (c) => c.waiting],
  ['open', 'Open orders', (c) => c.openOrders > 0],
  ['whatsapp', 'On WhatsApp', (c) => !!c.chat],
  ['leads', 'No order yet', (c) => c.orders.length === 0],
  ['repeat', 'Repeat customers', (c) => c.orders.length > 1],
];
const PAGE = 200;

export default async function Customers({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireRole('HQ');
  const sp = await searchParams;
  const f = FILTERS.find(([k]) => k === sp.f) ?? FILTERS[0];
  const q = (sp.q ?? '').trim();
  const all = await loadCustomers();
  const rows = all.filter((c) => f[2](c) && matchesCustomer(c, q));
  const shown = rows.slice(0, PAGE);
  const href = (p: Record<string, string | null>) => {
    const u = new URLSearchParams(); const m = { f: f[0] === 'all' ? null : f[0], q: q || null, ...p };
    for (const [k, v] of Object.entries(m)) if (v) u.set(k, v);
    return `/hq/customers${u.size ? `?${u}` : ''}`;
  };
  const count = (k: string) => all.filter(FILTERS.find(([x]) => x === k)![2]).length;

  return (
    <main className="page">
      <div className="toolbar">
        <h2>Customers</h2>
        <span className="sub2">{all.length} people from Shopify orders and WhatsApp</span>
        <div className="spacer" />
        <form action="/hq/customers" method="get" className="btns" role="search">
          {f[0] !== 'all' && <input type="hidden" name="f" value={f[0]} />}
          <input className="search" name="q" defaultValue={q} placeholder="Name, phone, email, town or order #" aria-label="Search customers" />
          <button className="btn ghost sm">Search</button>
          {q && <Link className="btn ghost sm" href={href({ q: null })}>Clear</Link>}
        </form>
      </div>
      <div className="toolbar">
        {FILTERS.map(([k, l]) => (
          <Link key={k} className="chip" aria-current={f[0] === k ? 'page' : undefined} href={href({ f: k === 'all' ? null : k })} style={{ textDecoration: 'none' }}>
            {l}{k !== 'all' && <> <span className="num">{count(k)}</span></>}
          </Link>
        ))}
      </div>
      <div className="tbl-wrap">
        <table className="otbl">
          <thead><tr><th>Customer</th><th>Contact</th><th>Orders</th><th>Last WhatsApp</th><th>Message</th></tr></thead>
          <tbody>
            {shown.map((c) => {
              const latest = c.orders[0];
              return (
                <tr key={c.key} className={c.waiting ? 'r-late' : ''}>
                  <td><Link className="lnk" href={customerHref(c.key)}>{c.name}</Link>{c.city && <><br /><span className="sub2">{c.city}</span></>}</td>
                  <td>{c.phone ?? <span className="sub2">No phone</span>}<br /><span className="sub2">{c.emails[0] ?? 'No email'}</span></td>
                  <td>{latest ? <>
                    <Link className="lnk" href={`/hq/orders/${latest.id}`}>{latest.name}</Link> · {STAGE_LABEL[latest.stage as Stage] ?? latest.stage}
                    <br /><span className="sub2">{c.orders.length === 1 ? day(latest.placedAt) : `${c.orders.length} orders · last ${day(latest.placedAt)}`}</span>
                  </> : <Pill tone="info">No order yet</Pill>}</td>
                  <td>{c.chat ? <>
                    {c.waiting ? <Pill tone="bad">Waiting for reply</Pill> : <span className="sub2">{c.chat.lastDirection === 'out' ? '↩ ' : ''}{(c.chat.lastPreview ?? '').slice(0, 50)}</span>}
                    <br /><span className="sub2">{c.chat.lastMessageAt ? day(c.chat.lastMessageAt) : ''}</span>
                  </> : <span className="sub2">—</span>}</td>
                  <td><div className="btns">
                    {c.chat ? <Link className="btn ghost sm" href={`/hq/whatsapp?c=${c.chat.waId}`}>WhatsApp{c.chat.unread ? ` (${c.chat.unread})` : ''}</Link>
                      : c.waId ? <Link className="btn ghost sm" href={`${customerHref(c.key)}#whatsapp`}>WhatsApp</Link> : null}
                    {c.emails.length > 0 && <Link className="btn ghost sm" href={`${customerHref(c.key)}#email`}>Email</Link>}
                  </div></td>
                </tr>
              );
            })}
            {!shown.length && <tr><td colSpan={5} className="sub2">{q ? `Nobody matches “${q}”.` : 'No customers here yet.'}</td></tr>}
          </tbody>
        </table>
      </div>
      {rows.length > PAGE && <p className="sub2">Showing the {PAGE} most recent of {rows.length}. Search to find someone older.</p>}
    </main>
  );
}
