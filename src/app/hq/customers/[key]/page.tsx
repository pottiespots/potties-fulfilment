import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { loadCustomer } from '@/lib/crm';
import { STAGE_LABEL } from '@/lib/rules';
import { day, dayTime, time } from '@/lib/format';
import { trackingUrl } from '@/lib/labels';
import { emailMethod } from '@/lib/notify';
import { windowOpen } from '@/lib/whatsapp-parse';
import { listTemplates, whatsappConfigured, type WaTemplate } from '@/lib/whatsapp';
import { ActForm, Submit } from '@/components/client';
import { CustomerEmailForm, type EmailPreset } from '@/components/crm';
import { WaComposer, WaTemplateForm } from '@/components/whatsapp';
import { Pill } from '@/components/ui';
import { emailCustomer, saveCustomerNote } from '@/app/actions/crm';
import { sendWhatsApp, sendWhatsAppTemplate } from '@/app/actions/whatsapp';
import type { Stage } from '@/lib/db/schema';

export const metadata = { title: 'Customer · Potties' };

const OPEN = new Set(['NEW', 'SENT', 'ACCEPTED', 'MANUFACTURING', 'PACKING', 'PACKED', 'SHIPPED']);
const first = (n: string) => n.split(' ')[0] || 'there';
let tplCache: { at: number; list: WaTemplate[] } | null = null;
async function templates() {
  if (!whatsappConfigured()) return [];
  if (tplCache && Date.now() - tplCache.at < 10 * 60e3) return tplCache.list;
  try { tplCache = { at: Date.now(), list: await listTemplates() }; return tplCache.list; } catch { return []; }
}

export default async function CustomerPage({ params }: { params: Promise<{ key: string }> }) {
  await requireRole('HQ');
  const key = decodeURIComponent((await params).key);
  const data = await loadCustomer(key);
  if (!data) notFound();
  const { customer: c, messages, emails, note, lines } = data;
  const now = new Date();
  const name = first(c.name);
  const latest = c.orders[0];
  const openOrder = c.orders.find((o) => OPEN.has(o.stage));
  const focus = openOrder ?? latest;
  const itemsOf = (id: string) => lines.filter((l) => l.orderId === id).map((l) => `${l.quantity} × ${l.title}`).join(', ');

  // Ready-made emails, filled in with this customer's most relevant order.
  const presets: EmailPreset[] = [];
  if (focus) {
    const stage = STAGE_LABEL[focus.stage as Stage]?.toLowerCase() ?? focus.stage;
    presets.push({ label: `Update on ${focus.name}`, orderId: focus.id, subject: `Your Potties order ${focus.name}`,
      body: `Hi ${name},\n\nA quick update on your Potties order ${focus.name}: it is currently ${stage}.${focus.shipBy && OPEN.has(focus.stage) && focus.stage !== 'SHIPPED' ? ` It is scheduled to leave our foundry by ${day(focus.shipBy)}.` : ''}\n\nIf you have any questions, just reply to this email or WhatsApp us on 072 247 8515.\n\nKind regards,\nPotties` });
    if (focus.trackingNumber) presets.push({ label: 'Tracking details', orderId: focus.id, subject: `Tracking for your Potties order ${focus.name}`,
      body: `Hi ${name},\n\nYour order ${focus.name} is on its way with ${focus.trackingCompany ?? 'the courier'}.\nTracking number: ${focus.trackingNumber}${trackingUrl(focus.trackingCompany ?? null, focus.trackingNumber) ? `\nTrack it here: https://thecourierguy.co.za/tracking/` : ''}\n\nKind regards,\nPotties` });
  }
  if (latest?.stage === 'DELIVERED') presets.push({ label: 'Thank you', orderId: latest.id, subject: 'Thank you for choosing Potties',
    body: `Hi ${name},\n\nThank you for your order ${latest.name}. We hope you enjoy cooking with your Potties!\n\nIf you have a moment, we would love a photo of your first potjie, or a quick review.\n\nKind regards,\nPotties` });
  presets.push({ label: 'Blank', subject: '', body: `Hi ${name},\n\n\n\nKind regards,\nPotties` });

  const chat = c.chat;
  const open = chat ? windowOpen(chat.lastInboundAt, now) : false;
  const tpl = c.waId && whatsappConfigured() && !open ? await templates() : [];
  const quick = [
    ...(focus ? [{ label: `Update on ${focus.name}`, text: `Hi ${name}, your Potties order ${focus.name} is ${STAGE_LABEL[focus.stage as Stage]?.toLowerCase() ?? focus.stage}.` }] : []),
    { label: 'We’ll check', text: `Thanks ${name}, we’re checking and will get back to you shortly.` },
  ];

  return (
    <main className="page fpage">
      <Link href="/hq/customers" className="back">← Customers</Link>
      <div className="ohead">
        <div>
          <h1>{c.name}</h1>
          <div className="sub">{[c.phone, ...c.emails, c.city].filter(Boolean).join(' · ') || 'No contact details'}</div>
        </div>
        <div className="btns">
          {chat && <Link className="btn ghost sm" href={`/hq/whatsapp?c=${chat.waId}`}>Open WhatsApp chat{chat.unread ? ` (${chat.unread})` : ''}</Link>}
          {c.emails[0] && <a className="btn ghost sm" href="#email">Email</a>}
        </div>
      </div>

      <div className="fgrid">
        <aside className="fside stack">
          <section className="sec">
            <h4>At a glance</h4>
            <div className="kv"><span>Orders</span>{c.orders.length}{c.openOrders ? ` (${c.openOrders} open)` : ''}</div>
            <div className="kv"><span>Customer since</span>{c.orders.length ? day(c.orders[c.orders.length - 1].placedAt) : 'No order yet'}</div>
            <div className="kv"><span>Last WhatsApp</span>{chat?.lastMessageAt ? dayTime(chat.lastMessageAt) : '—'}{c.waiting && <> <Pill tone="bad">Waiting for reply</Pill></>}</div>
            <div className="kv"><span>Last email</span>{emails[0] ? dayTime(emails[0].createdAt) : '—'}</div>
          </section>
          <section className="sec">
            <h4>Note</h4>
            <ActForm action={saveCustomerNote.bind(null, c.key)}>
              <textarea name="note" rows={4} defaultValue={note?.note ?? ''} placeholder="Anything to remember about this customer (only HQ sees this)" style={{ width: '100%' }} />
              <div className="btns"><Submit className="btn ghost sm">Save note</Submit>{note && <span className="sub2">{note.updatedBy}, {day(note.updatedAt)}</span>}</div>
            </ActForm>
          </section>
        </aside>

        <div className="stack fmain">
          <section className="sec" id="orders">
            <h4>Orders</h4>
            {c.orders.length ? (
              <div className="tbl-wrap"><table className="otbl">
                <thead><tr><th>Order</th><th>Items</th><th>Stage</th><th>Tracking</th></tr></thead>
                <tbody>{c.orders.map((o) => (
                  <tr key={o.id}>
                    <td><Link className="lnk" href={`/hq/orders/${o.id}`}>{o.name}</Link><br /><span className="sub2">{day(o.placedAt)}</span></td>
                    <td>{itemsOf(o.id) || <span className="sub2">—</span>}</td>
                    <td>{STAGE_LABEL[o.stage as Stage] ?? o.stage}</td>
                    <td>{o.trackingNumber ?? <span className="sub2">—</span>}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : <p className="sub2">No Shopify orders yet. This person has only been in touch on WhatsApp.</p>}
          </section>

          <section className="sec" id="whatsapp">
            <h4>WhatsApp</h4>
            {!c.waId ? <p className="sub2">No phone number on file.</p> : (
              <>
                {messages.length > 0 ? (
                  <div className="crm-msgs">
                    {messages.map((m) => (
                      <div key={m.id} className={`crm-msg ${m.direction === 'in' ? 'in' : 'out'}`}>
                        <span className="sub2">{m.direction === 'in' ? c.name : m.sentBy ?? 'Potties'} · {day(m.createdAt)} {time(m.createdAt)}</span>
                        <div>{m.body ?? `[${m.type}]`}</div>
                      </div>
                    ))}
                  </div>
                ) : <p className="sub2">No WhatsApp messages yet.</p>}
                {!whatsappConfigured() ? <p className="sub2">WhatsApp is not connected.</p>
                  : open && chat ? <WaComposer action={sendWhatsApp.bind(null, chat.waId)} quick={quick} />
                  : tpl.length ? <>
                      <p className="sub2">{chat ? `More than 24 hours since ${name} last wrote, so` : 'To write first,'} WhatsApp only allows an approved template.</p>
                      <WaTemplateForm action={sendWhatsAppTemplate} templates={tpl} to={c.waId} name={c.name} defaults={[name, focus?.name ?? '']} />
                    </>
                  : <p className="sub2">To message {name} first, create an approved template in WhatsApp Manager (e.g. “order_update”). Until then, reply when they write to you.</p>}
              </>
            )}
          </section>

          <section className="sec" id="email">
            <h4>Email</h4>
            <CustomerEmailForm action={emailCustomer.bind(null, c.key)} emails={c.emails} orders={c.orders.map((o) => ({ id: o.id, name: o.name }))} presets={presets} enabled={!!emailMethod()} />
            {emails.length > 0 && <>
              <h4 style={{ marginTop: 16 }}>Sent emails</h4>
              {emails.map((e) => (
                <details key={e.id} className="more">
                  <summary>{dayTime(e.createdAt)} · {e.subject} {e.status === 'sent' ? <Pill tone="ok">Sent</Pill> : <Pill tone="bad">{e.status === 'not_configured' ? 'Not sent: email off' : 'Failed'}</Pill>}</summary>
                  <p className="sub2">To {e.to} · by {e.sentBy}{e.error ? ` · ${e.error}` : ''}</p>
                  <pre className="crm-body">{e.body}</pre>
                </details>
              ))}
            </>}
          </section>
        </div>
      </div>
    </main>
  );
}
