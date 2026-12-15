import Link from 'next/link';
import { asc, desc, eq } from 'drizzle-orm';
import { requireRole } from '@/lib/auth';
import { db, schema } from '@/lib/db';
import type { Order, WaMessage } from '@/lib/db/schema';
import { STAGE_LABEL } from '@/lib/rules';
import { day, time, initials } from '@/lib/format';
import { trackingUrl } from '@/lib/labels';
import { windowOpen } from '@/lib/whatsapp-parse';
import { listTemplates, waStamp, whatsappConfigured, type WaTemplate } from '@/lib/whatsapp';
import { ActButton, ActForm, FilterBox, Submit } from '@/components/client';
import { WaComposer, WaLive, WaMarkRead, WaScroll, WaTemplateForm } from '@/components/whatsapp';
import { Pill } from '@/components/ui';
import { linkConversationOrder, markConversationRead, markNoReplyNeeded, sendWhatsApp, sendWhatsAppTemplate, setConversationArchived } from '@/app/actions/whatsapp';

export const metadata = { title: 'WhatsApp · Potties' };

let tplCache: { at: number; list: WaTemplate[] } | null = null;
async function templates(): Promise<{ list: WaTemplate[]; error: string | null }> {
  if (!whatsappConfigured()) return { list: [], error: null };
  if (tplCache && Date.now() - tplCache.at < 10 * 60e3) return { list: tplCache.list, error: null };
  try { tplCache = { at: Date.now(), list: await listTemplates() }; return { list: tplCache.list, error: null }; }
  catch (e) { return { list: [], error: (e as Error).message }; }
}

const when = (d: Date | null, now: Date) => (!d ? '' : now.getTime() - d.getTime() < 20 * 3600e3 && day(d) === day(now) ? time(d) : day(d));
const firstName = (n: string | null) => (n ?? '').split(' ')[0] || 'there';

/** Ready-made replies about the linked order, filled in for checking before sending. */
function quickReplies(name: string | null, o: Order | null) {
  const q: { label: string; text: string }[] = [];
  if (o) {
    const stage: Record<string, string> = {
      NEW: 'confirmed and in our production queue', SENT: 'confirmed and in our production queue', ACCEPTED: 'confirmed and scheduled at the foundry',
      MANUFACTURING: 'being cast at the foundry', PACKING: 'being packed', PACKED: 'packed and waiting for the courier to collect',
      SHIPPED: `on its way with ${o.trackingCompany ?? 'the courier'}${o.trackingNumber ? `. Tracking number: ${o.trackingNumber}${trackingUrl(o.trackingCompany, o.trackingNumber) ? ' (track it at https://thecourierguy.co.za/tracking/)' : ''}` : ''}`,
      DELIVERED: 'delivered', CANCELLED: 'cancelled',
    };
    q.push({ label: `Status of ${o.name}`, text: `Hi ${firstName(name)}, your Potties order ${o.name} is ${stage[o.stage]}.` });
    if (['NEW', 'SENT', 'ACCEPTED', 'MANUFACTURING', 'PACKING', 'PACKED'].includes(o.stage)) {
      q.push({ label: 'Ship date', text: `Hi ${firstName(name)}, your order ${o.name} is scheduled to leave our foundry by ${day(o.shipBy)}. We’ll send your tracking number as soon as the courier collects it.` });
    }
  }
  q.push({ label: 'We’ll check', text: `Thanks ${firstName(name)}, we’re checking and will get back to you shortly.` });
  q.push({ label: 'Thank you', text: `Thank you ${firstName(name)}! Enjoy your Potties. 🔥` });
  return q;
}

function Ticks({ m }: { m: WaMessage }) {
  if (m.direction === 'in') return null;
  const t: Record<string, [string, string]> = { sending: ['🕓', 'Sending'], sent: ['✓', 'Sent'], delivered: ['✓✓', 'Delivered'], read: ['✓✓', 'Read'], failed: ['⚠', 'Not delivered'] };
  const [icon, label] = t[m.status] ?? ['', m.status];
  return <span className={`tick-${m.status}`} title={label} aria-label={label}>{icon}</span>;
}

function Media({ m }: { m: WaMessage }) {
  if (!m.mediaId) return null;
  const src = `/api/whatsapp/media/${encodeURIComponent(m.id)}`;
  if (m.type === 'image' || m.type === 'sticker') return <a href={src} target="_blank" rel="noreferrer"><img className="wa-img" src={src} alt={m.body ?? 'Photo from customer'} loading="lazy" /></a>;
  if (m.type === 'video') return <video className="wa-img" src={src} controls preload="none" />;
  if (m.type === 'audio') return <audio src={src} controls preload="none" />;
  return <a className="wa-doc" href={src} target="_blank" rel="noreferrer">📄 {m.filename ?? 'Document'}</a>;
}

export default async function WhatsApp({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireRole('HQ');
  const sp = await searchParams;
  const now = new Date();
  const show = sp.f === 'waiting' || sp.f === 'archived' ? sp.f : 'inbox';
  const [contacts, orders, stamp] = await Promise.all([
    db.select().from(schema.waContacts).orderBy(desc(schema.waContacts.lastMessageAt)),
    db.select().from(schema.orders).orderBy(desc(schema.orders.placedAt)),
    waStamp(),
  ]);
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const list = contacts.filter((c) => (show === 'archived' ? c.archived : !c.archived && (show === 'inbox' || c.lastDirection === 'in')));
  const waiting = contacts.filter((c) => !c.archived && c.lastDirection === 'in').length;
  const sel = sp.c ? contacts.find((c) => c.waId === sp.c) ?? null : null;
  const msgs = sel ? await db.select().from(schema.waMessages).where(eq(schema.waMessages.waId, sel.waId)).orderBy(asc(schema.waMessages.createdAt)) : [];
  const order = sel?.orderId ? orderById.get(sel.orderId) ?? null : null;
  const open = sel ? windowOpen(sel.lastInboundAt, now) : false;
  const tpl = await templates();
  const minsLeft = sel?.lastInboundAt ? Math.max(0, Math.floor((24 * 3600e3 - (now.getTime() - sel.lastInboundAt.getTime())) / 60e3)) : 0;
  const q = (p: Record<string, string | null>) => {
    const u = new URLSearchParams(); const m = { f: show === 'inbox' ? null : show, c: sel?.waId ?? null, ...p };
    for (const [k, v] of Object.entries(m)) if (v) u.set(k, v);
    return `/hq/whatsapp${u.size ? `?${u}` : ''}`;
  };
  const label = (c: { name: string | null; waId: string }) => c.name || `+${c.waId}`;

  return (
    <main className={`page wa-page ${sel ? 'has-sel' : ''}`}>
      <div className="toolbar">
        <h2>WhatsApp</h2>
        <WaLive stamp={stamp.stamp} />
        <div className="spacer" />
        {whatsappConfigured() && (
          <details className="more wa-new">
            <summary className="btn ghost sm">New message</summary>
            <div className="sec" style={{ marginTop: 8 }}>
              <h4>Message a customer</h4>
              <p className="sub2" style={{ marginTop: 0 }}>WhatsApp only lets a business write first with an approved template. Once the customer replies, you can chat freely for 24 hours.</p>
              <WaTemplateForm action={sendWhatsAppTemplate} templates={tpl.list} />
            </div>
          </details>
        )}
      </div>
      {!whatsappConfigured() && (
        <div className="flash warn" style={{ marginBottom: 14 }}>
          WhatsApp is not connected yet. Follow <b>README → WhatsApp inbox</b> to connect your number through Meta, then add the WHATSAPP_ settings in Netlify. Messages appear here as soon as it is connected.
        </div>
      )}
      {tpl.error && <div className="flash err" style={{ marginBottom: 14 }}>{tpl.error}</div>}

      <div className="wa-grid">
        <aside className="wa-list" id="wa-list">
          <div className="wa-filters">
            <Link className="chip" href={q({ f: null, c: null })} aria-current={show === 'inbox' ? 'page' : undefined}>Inbox</Link>
            <Link className="chip" href={q({ f: 'waiting', c: null })} aria-current={show === 'waiting' ? 'page' : undefined}>Waiting for reply {waiting > 0 && <span className="tbad">{waiting}</span>}</Link>
            <Link className="chip" href={q({ f: 'archived', c: null })} aria-current={show === 'archived' ? 'page' : undefined}>Archived</Link>
          </div>
          <FilterBox target="#wa-list" placeholder="Search name, number, order" />
          <div className="wa-items">
            {list.map((c) => {
              const o = c.orderId ? orderById.get(c.orderId) : null;
              return (
                <Link key={c.waId} href={q({ c: c.waId })} className={`wa-item ${c.waId === sel?.waId ? 'on' : ''} ${c.unread ? 'unread' : ''}`}
                  data-search={`${c.name ?? ''} ${c.waId} ${o?.name ?? ''}`} aria-current={c.waId === sel?.waId ? 'page' : undefined}>
                  <span className="av">{initials(c.name ?? '#')}</span>
                  <span className="wa-item-main">
                    <span className="wa-item-top"><b>{label(c)}</b><small>{when(c.lastMessageAt, now)}</small></span>
                    <span className="wa-item-bottom">
                      <span className="wa-prev">{c.lastDirection === 'out' && '↩ '}{c.lastDirection === 'done' && '✓ '}{c.lastPreview}</span>
                      {c.unread > 0 && <span className="wa-badge">{c.unread}</span>}
                    </span>
                    {o && <span className="wa-order">{o.name} · {STAGE_LABEL[o.stage]}</span>}
                  </span>
                </Link>
              );
            })}
            {!list.length && <div className="empty">{show === 'waiting' ? 'Nobody is waiting for a reply.' : show === 'archived' ? 'No archived chats.' : 'No WhatsApp messages yet.'}</div>}
          </div>
        </aside>

        <section className="wa-thread">
          {!sel ? <div className="empty wa-empty">Choose a chat on the left.</div> : (
            <>
              <WaMarkRead action={markConversationRead.bind(null, sel.waId)} unread={sel.unread} />
              <div className="wa-head">
                <Link href={q({ c: null })} className="wa-back" aria-label="Back to chats">←</Link>
                <span className="av">{initials(sel.name ?? '#')}</span>
                <div className="wa-head-main">
                  <b>{label(sel)}</b>
                  <small>+{sel.waId} · {open ? <span className="ok-t">Reply window open, {Math.floor(minsLeft / 60)} h {minsLeft % 60} min left</span> : <span className="warn-t">Reply window closed: template only</span>}</small>
                </div>
                {sel.lastDirection === 'in' && <ActButton className="btn ghost sm" action={markNoReplyNeeded.bind(null, sel.waId)}>No reply needed</ActButton>}
                <ActButton className="btn ghost sm" action={setConversationArchived.bind(null, sel.waId, !sel.archived)}>{sel.archived ? 'Unarchive' : 'Archive'}</ActButton>
              </div>
              <div className="wa-orderbar">
                {order ? (
                  <>
                    <Link className="lnk" href={`/hq/orders/${order.id}`}><b>{order.name}</b></Link>
                    <Pill tone="info">{STAGE_LABEL[order.stage]}</Pill>
                    <span className="sub2">ship by {day(order.shipBy)}</span>
                    {order.trackingNumber && <span className="sub2">· {order.trackingCompany} {order.trackingNumber}</span>}
                  </>
                ) : <span className="sub2">No order linked to this number.</span>}
                <details className="more" style={{ marginLeft: 'auto' }}>
                  <summary>{order ? 'Change order' : 'Link an order'}</summary>
                  <ActForm action={linkConversationOrder.bind(null, sel.waId)}>
                    <div className="btns" style={{ marginTop: 6 }}>
                      <select name="orderId" defaultValue={order?.id ?? ''} className="search" style={{ width: 'auto' }} aria-label="Order">
                        <option value="">No order</option>
                        {orders.slice(0, 60).map((o) => <option key={o.id} value={o.id}>{o.name} · {o.customerName}</option>)}
                      </select>
                      <Submit className="btn ghost sm">Save</Submit>
                    </div>
                  </ActForm>
                </details>
              </div>
              <div className="wa-msgs">
                {msgs.map((m, i) => {
                  const newDay = i === 0 || day(msgs[i - 1].createdAt) !== day(m.createdAt);
                  return (
                    <div key={m.id}>
                      {newDay && <div className="wa-day">{day(m.createdAt)}</div>}
                      <div className={`wa-msg ${m.direction} ${m.type === 'reaction' ? 'reaction' : ''}`}>
                        <Media m={m} />
                        {m.body && <div className="wa-text">{m.body}</div>}
                        <div className="wa-meta">
                          {m.direction === 'out' && m.sentBy && <span>{m.sentBy.replace('Potties HQ · ', '')}</span>}
                          <span>{time(m.createdAt)}</span><Ticks m={m} />
                        </div>
                        {m.status === 'failed' && m.error && <div className="wa-err">{m.error}</div>}
                      </div>
                    </div>
                  );
                })}
                {!msgs.length && <div className="empty">No messages yet.</div>}
                <WaScroll count={msgs.length} />
              </div>
              {open
                ? <WaComposer action={sendWhatsApp.bind(null, sel.waId)} quick={quickReplies(sel.name, order)} disabledReason={whatsappConfigured() ? null : 'WhatsApp is not connected yet.'} />
                : <div className="wa-tplbox">
                    <p className="sub2" style={{ margin: '0 0 8px' }}>It’s been more than 24 hours since {firstName(sel.name)} last wrote, so WhatsApp only allows an approved template. When they reply, you can chat freely again.</p>
                    <WaTemplateForm action={sendWhatsAppTemplate} templates={tpl.list} to={sel.waId} name={sel.name} defaults={[firstName(sel.name), order?.name ?? '']} />
                  </div>}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
