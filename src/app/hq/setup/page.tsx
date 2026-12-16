import { desc, sql } from 'drizzle-orm';
import { requireRole } from '@/lib/auth';
import { db, schema } from '@/lib/db';
import { dayTime } from '@/lib/format';
import { syncRuns } from '@/lib/db/schema';
import { gql, shopifyConfigured } from '@/lib/shopify';
import { emailMethod, foundryEmailOn, verifyEmail } from '@/lib/notify';
import { makeAccessKey, revokeAccessKey, sendTestEmail, setFoundryEmails } from '@/app/actions/access';
import { listTemplates, waFindWaba, waPhoneInfo, waWebhookSubscribed, webhookLog, type WaPhoneInfo } from '@/lib/whatsapp';
import { subscribeWhatsAppWebhooks } from '@/app/actions/whatsapp';
import { Pill } from '@/components/ui';
import { ActButton, ActForm, Submit } from '@/components/client';
import { savePackingSlipTemplate } from '@/app/actions/hq';
import { getPackingSlipTemplate } from '@/lib/shopify-packing-slip';
import { orders as ordersTable } from '@/lib/db/schema';

export const metadata = { title: 'Connections · Potties' };

type Check = { name: string; ok: boolean | null; detail: string; fix?: string };

export default async function Setup() {
  await requireRole('HQ');
  const checks: Check[] = [];
  try { await db.execute(sql`select 1`); checks.push({ name: 'Database', ok: true, detail: 'Connected' }); }
  catch (e) { checks.push({ name: 'Database', ok: false, detail: (e as Error).message }); }

  if (shopifyConfigured()) {
    try {
      const d = await gql<{ shop: { name: string; myshopifyDomain: string } }>('{ shop { name myshopifyDomain } }');
      checks.push({ name: 'Shopify', ok: true, detail: `Connected to ${d.shop.name} (${d.shop.myshopifyDomain})` });
    } catch (e) {
      checks.push({ name: 'Shopify', ok: false, detail: (e as Error).message, fix: 'Check SHOPIFY_STORE_DOMAIN, SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET, and that the app is installed on your store.' });
    }
  } else checks.push({ name: 'Shopify', ok: false, detail: 'Not connected yet', fix: 'Add SHOPIFY_STORE_DOMAIN, SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET in your hosting settings.' });

  checks.push(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    ? { name: 'File storage', ok: true, detail: `Supabase bucket “${process.env.SUPABASE_BUCKET || 'fulfilment'}”` }
    : { name: 'File storage', ok: !(process.env.VERCEL || process.env.NETLIFY) ? null : false, detail: (process.env.VERCEL || process.env.NETLIFY) ? 'Not set: photos and invoices can’t be uploaded' : 'Local disk (development only)', fix: 'Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.' });
  {
    const em = await verifyEmail();
    const who = `Foundry: ${process.env.FOUNDRY_NOTIFY_EMAIL || 'not set'} · HQ: ${process.env.HQ_NOTIFY_EMAIL || 'not set'} · LL: ${process.env.LL_ORDER_EMAIL || 'not set'}`;
    checks.push(!emailMethod()
      ? { name: 'Email', ok: null, detail: 'Off. Reminders are only written in the order history.', fix: 'Add SMTP_USER + SMTP_PASS (Gmail app password), or RESEND_API_KEY, and the notify emails. See README → Email.' }
      : { name: 'Email', ok: em.ok, detail: `${em.detail} · ${who}`, fix: em.ok ? undefined : 'Fix the email settings in Netlify and redeploy.' });
  }
  checks.push(process.env.CRON_SECRET
    ? { name: 'Daily reminders', ok: true, detail: 'Runs at 07:00 Mon–Sat (also keeps the free Supabase project awake)' }
    : { name: 'Daily reminders', ok: false, detail: 'CRON_SECRET not set, so the morning job is switched off', fix: 'Add CRON_SECRET (any long random text) in your hosting settings.' });
  const [lastRun] = await db.select().from(syncRuns).orderBy(desc(syncRuns.createdAt)).limit(1);
  checks.push((process.env.INTEGRATION_TOKEN ?? '').length >= 32
    ? (lastRun
        ? { name: 'COGS sheet sync', ok: lastRun.ok && Date.now() - lastRun.createdAt.getTime() < 36 * 36e5, detail: `Last run ${lastRun.createdAt.toISOString().slice(0, 16).replace('T', ' ')} UTC: ${lastRun.summary.slice(0, 200)}`, fix: 'Check the Potties sync script at script.google.com (Executions).' }
        : { name: 'COGS sheet sync', ok: null, detail: 'Connection key is set. Waiting for the first run of the Google sync script.' })
    : { name: 'COGS sheet sync', ok: false, detail: 'INTEGRATION_TOKEN not set', fix: 'Add INTEGRATION_TOKEN (40+ random characters) in your hosting settings and in the daily routine.' });
  // WhatsApp inbox (Meta Cloud API)
  const waMissing = ['WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'].filter((k) => !process.env[k]);
  if (waMissing.length === 4) checks.push({ name: 'WhatsApp inbox', ok: null, detail: 'Not connected yet', fix: 'Optional: follow README → WhatsApp inbox, then add the WHATSAPP_ settings.' });
  else if (waMissing.length) checks.push({ name: 'WhatsApp inbox', ok: false, detail: `Missing: ${waMissing.join(', ')}`, fix: 'Add the missing settings in Netlify and redeploy.' });
  let wa: { info: WaPhoneInfo; hook: Awaited<ReturnType<typeof webhookLog>> | null; waba: Awaited<ReturnType<typeof waFindWaba>> | null; sub: { subscribed: boolean; appName: string | null } | null; subError: string | null } | null = null;
  if (!waMissing.length) {
    try {
      const n = await waPhoneInfo();
      let sub = null, subError = null;
      const waba = await waFindWaba().catch(() => null);
      try { sub = await waWebhookSubscribed(); } catch (e) { subError = (e as Error).message; }
      wa = { info: n, hook: await webhookLog().catch(() => null), waba, sub, subError };
      const tpls = await listTemplates().catch(() => null);
      checks.push({ name: 'WhatsApp inbox', ok: true,
        detail: `Connected to ${n.display_phone_number} (${n.verified_name}${n.quality_rating ? `, quality ${n.quality_rating.toLowerCase()}` : ''}) · ${tpls === null ? 'templates not readable (set WHATSAPP_BUSINESS_ACCOUNT_ID)' : `${tpls.length} approved template${tpls.length === 1 ? '' : 's'}`} · Webhook: ${process.env.APP_URL || ''}/api/whatsapp/webhook` });
    } catch (e) {
      checks.push({ name: 'WhatsApp inbox', ok: false, detail: (e as Error).message, fix: 'Check WHATSAPP_PHONE_NUMBER_ID and that the access token is a permanent System User token with whatsapp_business_messaging.' });
    }
  }
  checks.push({ name: 'Proof approval before tracking', ok: null, detail: process.env.REQUIRE_HQ_PROOF_APPROVAL === 'true' ? 'Required' : 'Not required (HQ approval is a reminder only)' });

  const keys = await db.select().from(schema.apiKeys).orderBy(desc(schema.apiKeys.createdAt));
  const slip = await getPackingSlipTemplate();
  const foundryOn = await foundryEmailOn();
  const [latest] = await db.select({ id: ordersTable.id, name: ordersTable.name }).from(ordersTable).orderBy(desc(ordersTable.placedAt)).limit(1);
  return (
    <main className="page narrow">
      <div className="hello"><div><h2>Connections</h2><p>Use this after going live to check everything is plugged in.</p></div></div>
      <div className="tbl-wrap">
        <table style={{ minWidth: 560 }}>
          <tbody>
            {checks.map((c) => (
              <tr key={c.name}>
                <td style={{ width: 170 }}><b>{c.name}</b></td>
                <td>{c.ok === true ? <Pill tone="ok">Working</Pill> : c.ok === false ? <Pill tone="bad">Needs attention</Pill> : <Pill>Info</Pill>}</td>
                <td>{c.detail}{c.fix && c.ok !== true && <><br /><span className="sub2">{c.fix}</span></>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {emailMethod() && (
        <section className="sec" style={{ marginTop: 20 }} id="email">
          <h4>Email</h4>
          <div className="kv"><span>Emails to the foundry ({process.env.FOUNDRY_NOTIFY_EMAIL || 'not set'})</span>
            {foundryOn ? <><Pill tone="ok">On</Pill> New orders, reminders, the morning deadline list, invoice and payment notes are emailed.</>
              : <><Pill tone="mute">Off</Pill> Nothing is emailed to the foundry. Everything is still written in the order history.</>}</div>
          <div className="btns" style={{ marginTop: 10 }}>
            <ActButton className="btn ghost sm" action={sendTestEmail}>Send a test email to HQ ({process.env.HQ_NOTIFY_EMAIL || 'not set'})</ActButton>
            {foundryOn
              ? <ActButton className="btn ghost sm" action={setFoundryEmails.bind(null, false)}>Switch foundry emails off</ActButton>
              : <ActButton className="btn ghost sm" action={setFoundryEmails.bind(null, true)} confirm={`Start emailing the foundry at ${process.env.FOUNDRY_NOTIFY_EMAIL || '(not set)'}? They will get new orders, reminders and a morning deadline list.`}>Switch foundry emails on</ActButton>}
          </div>
        </section>
      )}
      {wa && (
        <section className="sec" style={{ marginTop: 20 }} id="whatsapp">
          <h4>WhatsApp number details</h4>
          <div className="grid2">
            <div className="kv"><span>Number</span>{wa.info.display_phone_number} · {wa.info.verified_name}</div>
            <div className="kv"><span>On the WhatsApp Cloud API</span>{wa.info.platform_type === undefined ? 'Unknown' : wa.info.platform_type === 'CLOUD_API' ? 'Yes' : `No (${wa.info.platform_type})`}</div>
            <div className="kv"><span>Still used in the phone app (coexistence)</span>{wa.info.is_on_biz_app === undefined ? 'Unknown' : wa.info.is_on_biz_app ? 'Yes: replies typed on the phone also show here' : 'No'}</div>
            <div className="kv"><span>Status</span>{[wa.info.status, wa.info.code_verification_status, wa.info.messaging_limit_tier].filter(Boolean).join(' · ') || 'Unknown'}</div>
            <div className="kv"><span>WhatsApp account ID</span>{!wa.waba?.inUse ? 'Unknown (set WHATSAPP_BUSINESS_ACCOUNT_ID)'
              : wa.waba.auto ? `${wa.waba.inUse}, found automatically (it owns this number). Netlify has ${wa.waba.configured || 'nothing'}; you can change WHATSAPP_BUSINESS_ACCOUNT_ID to ${wa.waba.inUse} next time you edit settings.`
              : wa.waba.verified ? `${wa.waba.inUse} (matches Netlify)`
              : `${wa.waba.inUse} from Netlify, but the token cannot see this number under it. ${wa.waba.note ?? ''}`}</div>
            <div className="kv"><span>Last call from Meta</span>{!wa.hook?.last ? 'None yet. Meta has not sent anything to the webhook (check Webhook fields → messages is Subscribed).'
              : `${new Date(wa.hook.last.at).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg' })}: ${wa.hook.last.result}${wa.hook.last.fields.length ? ` (${wa.hook.last.fields.join(', ')})` : ''}${wa.hook.last.result !== 'ok' && wa.hook.lastOk ? `. Last accepted: ${new Date(wa.hook.lastOk.at).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg' })}` : ''}`}</div>
            <div className="kv"><span>Messages sent to the dashboard</span>{wa.sub ? (wa.sub.subscribed ? `Yes (app “${wa.sub.appName}”)` : 'Not yet') : `Could not check: ${wa.subError}`}</div>
          </div>
          {wa.info.platform_type && wa.info.platform_type !== 'CLOUD_API' && (
            <div className="flash warn" style={{ marginTop: 10 }}>This number is linked to the WhatsApp account but is not on the Cloud API yet, so the dashboard cannot send or receive. Do not “register” it without checking first: on a normal setup, registering moves the number off the phone app.</div>
          )}
          {wa.sub && !wa.sub.subscribed && (
            <div className="btns" style={{ marginTop: 10 }}><ActButton action={subscribeWhatsAppWebhooks}>Send this WhatsApp account’s messages to the dashboard</ActButton></div>
          )}
        </section>
      )}
      <section className="sec" style={{ marginTop: 20 }} id="claude">
        <h4>Claude access</h4>
        <p className="sub2" style={{ marginTop: 0 }}>A key lets Claude <b>read</b> orders, customers, WhatsApp chats and invoices to help you, without your login. It cannot change, send or delete anything. Each key is shown once, and you can revoke it here at any time.</p>
        {keys.length > 0 && (
          <div className="tbl-wrap"><table className="otbl">
            <thead><tr><th>Name</th><th>Key</th><th>Made</th><th>Last used</th><th /></tr></thead>
            <tbody>{keys.map((k) => (
              <tr key={k.id}>
                <td>{k.name}<br /><span className="sub2">read only</span></td>
                <td><code>{k.prefix}…</code></td>
                <td>{dayTime(k.createdAt)}<br /><span className="sub2">{k.createdBy}</span></td>
                <td>{k.lastUsedAt ? <>{dayTime(k.lastUsedAt)}<br /><span className="sub2">{k.lastUsedPath}</span></> : <span className="sub2">Never</span>}</td>
                <td>{k.revokedAt ? <Pill tone="mute">Revoked</Pill> : <ActButton className="btn ghost sm" action={revokeAccessKey.bind(null, k.id)} confirm="Revoke this key? Anything using it stops working.">Revoke</ActButton>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <ActForm action={makeAccessKey}>
          <div className="btns"><input className="search" name="name" defaultValue="Claude" aria-label="Key name" style={{ width: 'auto' }} /><Submit className="btn ghost sm">Make a new key</Submit></div>
        </ActForm>
      </section>

      <section className="sec" style={{ marginTop: 20 }} id="packing-slip">
        <h4>Packing slip template {slip.custom ? <Pill tone="ok">Your Shopify template</Pill> : <Pill>Shopify standard</Pill>}</h4>
        <p className="kv" style={{ marginTop: 0 }}>
          Packing slips use the same layout as Shopify. If you changed yours in Shopify, copy it here so they match exactly:
          Shopify admin → <b>Settings → Shipping and delivery → Packing slips → Edit</b>, select all the code, copy, paste below and save.
          Leave empty to use Shopify’s standard packing slip.
          {latest && <> <a className="lnk" href={`/api/orders/${latest.id}/packing-slip`} target="_blank" rel="noreferrer">Preview with {latest.name}</a></>}
        </p>
        <ActForm action={savePackingSlipTemplate}>
          <label className="field"><span className="sub2">Template code (Liquid)</span>
            <textarea name="template" rows={10} defaultValue={slip.custom ? slip.template : ''} placeholder="Paste your Shopify packing slip template here, or leave empty for the standard one" style={{ fontFamily: 'var(--mono)', fontSize: 12 }} />
          </label>
          <div className="btns" style={{ marginTop: 8 }}><Submit>Save template</Submit></div>
        </ActForm>
      </section>
    </main>
  );
}
