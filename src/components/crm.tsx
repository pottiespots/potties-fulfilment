'use client';
import { useState } from 'react';
import { Msg, useActForm } from './client';

type Res = { ok?: string; error?: string } | null;
export type EmailPreset = { label: string; subject: string; body: string; orderId?: string };

/** Email a customer: pick a ready-made text (filled in with their order), check it, send. */
export function CustomerEmailForm({ action, emails, orders, presets, enabled }: {
  action: (p: Res, fd: FormData) => Promise<Res>;
  emails: string[]; orders: { id: string; name: string }[]; presets: EmailPreset[]; enabled: boolean;
}) {
  const { r, pending, onSubmit } = useActForm(action, false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [orderId, setOrderId] = useState(orders[0]?.id ?? '');
  const use = (p: EmailPreset) => { setSubject(p.subject); setBody(p.body); if (p.orderId) setOrderId(p.orderId); };
  return (
    <form onSubmit={onSubmit}>
      {presets.length > 0 && <div className="btns" style={{ marginBottom: 8 }}>
        {presets.map((p) => <button key={p.label} type="button" className="chip" onClick={() => use(p)}>{p.label}</button>)}
      </div>}
      <div className="grid2">
        <label className="field">To
          {emails.length > 1 ? <select name="to" defaultValue={emails[0]}>{emails.map((e) => <option key={e}>{e}</option>)}</select>
            : <input name="to" type="email" defaultValue={emails[0] ?? ''} placeholder="name@example.com" required />}
        </label>
        <label className="field">About order
          <select name="orderId" value={orderId} onChange={(e) => setOrderId(e.target.value)}>
            <option value="">No specific order</option>
            {orders.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
      </div>
      <label className="field">Subject<input name="subject" value={subject} onChange={(e) => setSubject(e.target.value)} required /></label>
      <label className="field">Message<textarea name="body" rows={8} value={body} onChange={(e) => setBody(e.target.value)} required /></label>
      <div className="btns">
        <button className="btn" disabled={pending || !enabled} aria-busy={pending}>{pending ? 'Sending…' : 'Send email'}</button>
        {!enabled && <span className="sub2">Email is not set up yet (Logins → Check connections).</span>}
      </div>
      <Msg r={r} />
    </form>
  );
}
