'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useActForm } from './client';

type Res = { ok?: string; error?: string } | null;

/** Checks every few seconds (only while the tab is visible) and refreshes the inbox when something changed. */
export function WaLive({ stamp, every = 6000 }: { stamp: string; every?: number }) {
  const router = useRouter();
  const last = useRef(stamp);
  useEffect(() => { last.current = stamp; }, [stamp]);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (stop || document.visibilityState !== 'visible') return;
      try {
        const r = await fetch('/api/whatsapp/updates', { cache: 'no-store' });
        if (r.ok) { const j = await r.json(); if (j.stamp !== last.current) { last.current = j.stamp; router.refresh(); } }
      } catch { /* offline for a moment */ }
    };
    const id = setInterval(tick, every);
    const onVis = () => { if (document.visibilityState === 'visible') tick(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { stop = true; clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [router, every]);
  return <span className="wa-live" title="Updates automatically"><i /> Live</span>;
}

/** Keeps the conversation scrolled to the newest message. */
export function WaScroll({ count }: { count: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => { ref.current?.parentElement?.scrollTo({ top: 1e9 }); }, [count]);
  return <span ref={ref} hidden />;
}

/** Marks the conversation read (and sends blue ticks) when it is opened with unread messages. */
export function WaMarkRead({ action, unread }: { action: () => Promise<Res>; unread: number }) {
  const [, start] = useTransition();
  useEffect(() => { if (unread > 0) start(async () => { await action(); }); }, [unread, action]);
  return null;
}

/** Reply box: Enter sends, Shift+Enter adds a new line. Quick replies fill the box for checking before sending. */
export function WaComposer({ action, quick, disabledReason }: { action: (p: Res, fd: FormData) => Promise<Res>; quick: { label: string; text: string }[]; disabledReason?: string | null }) {
  const { r, pending, onSubmit } = useActForm(action, true);
  const ta = useRef<HTMLTextAreaElement>(null);
  const [len, setLen] = useState(0);
  useEffect(() => { if (r?.ok) setLen(0); }, [r]);
  if (disabledReason) return <div className="wa-closed">{disabledReason}</div>;
  return (
    <form className="wa-compose" onSubmit={onSubmit}>
      {quick.length > 0 && (
        <div className="wa-quick">{quick.map((q) => (
          <button key={q.label} type="button" className="chip" onClick={() => { if (ta.current) { ta.current.value = q.text; setLen(q.text.length); ta.current.focus(); } }}>{q.label}</button>
        ))}</div>
      )}
      <div className="wa-row">
        <textarea ref={ta} name="body" rows={2} placeholder="Type a reply…  (Enter sends, Shift+Enter for a new line)" maxLength={4096}
          onChange={(e) => setLen(e.target.value.length)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
        <button className="btn" disabled={pending || !len}>{pending ? 'Sending…' : 'Send'}</button>
      </div>
      {r?.error && <div className="flash err" role="alert">{r.error}</div>}
    </form>
  );
}

/** Template picker: shows the template's text and one box per {{n}} field. */
export function WaTemplateForm({ action, templates, to, name, defaults }: {
  action: (p: Res, fd: FormData) => Promise<Res>;
  templates: { name: string; language: string; category: string; body: string; params: number }[];
  to?: string; name?: string | null; defaults?: string[];
}) {
  const { r, pending, onSubmit } = useActForm(action, false);
  const [sel, setSel] = useState(templates[0] ? `${templates[0].name}|${templates[0].language}` : '');
  const t = templates.find((x) => `${x.name}|${x.language}` === sel);
  if (!templates.length) return <div className="wa-closed">No approved message templates yet. Create one in Meta’s WhatsApp Manager (Message templates); once Meta approves it, it shows here.</div>;
  return (
    <form className="wa-tpl" onSubmit={onSubmit}>
      {to ? <input type="hidden" name="to" value={to} /> : (
        <div className="grid2">
          <label className="field">Customer’s WhatsApp number<input name="to" required placeholder="082 123 4567 or +264 81 124 7290" /></label>
          <label className="field">Name (optional)<input name="name" defaultValue={name ?? ''} /></label>
        </div>
      )}
      <label className="field">Template<select name="template" value={sel} onChange={(e) => setSel(e.target.value)}>
        {templates.map((x) => <option key={`${x.name}|${x.language}`} value={`${x.name}|${x.language}`}>{x.name} ({x.language}, {x.category.toLowerCase()})</option>)}
      </select></label>
      {t && <>
        <input type="hidden" name="preview" value={t.body} />
        <div className="wa-tpl-body">{t.body}</div>
        {Array.from({ length: t.params }, (_, i) => (
          <label key={`${sel}-${i}`} className="field">Field {`{{${i + 1}}}`}<input name={`p${i + 1}`} required defaultValue={defaults?.[i] ?? ''} /></label>
        ))}
      </>}
      <div className="btns"><button className="btn" disabled={pending}>{pending ? 'Sending…' : 'Send template'}</button></div>
      {r?.error && <div className="flash err" role="alert">{r.error}</div>}
      {r?.ok && <div className="flash ok" role="status">{r.ok}</div>}
    </form>
  );
}
