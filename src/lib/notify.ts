import 'server-only';
import nodemailer from 'nodemailer';
import { eq } from 'drizzle-orm';
import { db, schema } from '@/lib/db';

// Email, two ways (whichever is set up in Netlify; Gmail wins if both are):
//  1. Gmail (or any SMTP): SMTP_USER + SMTP_PASS (a Google "app password"). No DNS changes needed.
//     Optional SMTP_HOST (default smtp.gmail.com) and SMTP_PORT (default 465).
//  2. Resend: RESEND_API_KEY + EMAIL_FROM on a domain verified at resend.com.
// With neither, emails are skipped (logged only), so the app works without email during setup.
export type EmailResult = { sent: boolean; reason?: string };

const clean = (v: string | undefined) => (v ?? '').trim().replace(/^["']|["']$/g, '').trim();
export function emailMethod(): 'smtp' | 'resend' | null {
  if (clean(process.env.SMTP_USER) && clean(process.env.SMTP_PASS)) return 'smtp';
  if (clean(process.env.RESEND_API_KEY)) return 'resend';
  return null;
}
/** The address emails come from, e.g. "Potties <pottiespots@gmail.com>". */
export function emailFrom() {
  const from = clean(process.env.EMAIL_FROM);
  if (emailMethod() === 'smtp') {
    const user = clean(process.env.SMTP_USER);
    // Gmail only sends as the account itself (or its verified aliases); keep the display name from EMAIL_FROM.
    const name = from.match(/^(.*?)\s*</)?.[1]?.replace(/"/g, '') || 'Potties';
    return from.includes(user) ? from : `${name} <${user}>`;
  }
  return from || 'Potties Orders <onboarding@resend.dev>';
}
const replyTo = () => clean(process.env.EMAIL_REPLY_TO) || undefined;

let transport: nodemailer.Transporter | null = null;
function smtp() {
  if (!transport) {
    const port = Number(clean(process.env.SMTP_PORT) || 465);
    transport = nodemailer.createTransport({
      host: clean(process.env.SMTP_HOST) || 'smtp.gmail.com', port, secure: port === 465,
      // Google shows app passwords as "abcd efgh ijkl mnop"; the spaces are not part of it.
      auth: { user: clean(process.env.SMTP_USER), pass: clean(process.env.SMTP_PASS).replace(/\s+/g, '') },
    });
  }
  return transport;
}

export async function sendEmail(to: string | undefined | null, subject: string, text: string): Promise<EmailResult> {
  if (!to) return { sent: false, reason: 'no recipient' };
  const list = to.split(',').map((s) => s.trim()).filter(Boolean);
  const method = emailMethod();
  if (!method) {
    console.info(`[email skipped] to=${to} subject=${subject}`);
    return { sent: false, reason: 'Email is not set up yet (Logins → Check connections → Email).' };
  }
  try {
    if (method === 'smtp') {
      await smtp().sendMail({ from: emailFrom(), to: list, subject, text, replyTo: replyTo() });
      return { sent: true };
    }
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${clean(process.env.RESEND_API_KEY)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: emailFrom(), to: list, subject, text, ...(replyTo() ? { reply_to: replyTo() } : {}) }),
    });
    if (!res.ok) {
      const body = await res.text();
      console.error('[email failed]', res.status, body);
      return { sent: false, reason: `Resend said ${res.status}: ${body.slice(0, 200)}` };
    }
    return { sent: true };
  } catch (e) {
    console.error('[email failed]', e);
    const m = (e as Error).message;
    return { sent: false, reason: /Invalid login|535|BadCredentials/i.test(m) ? 'Gmail refused the login: check SMTP_USER and the app password (SMTP_PASS).' : m };
  }
}

/** Checks the login without sending anything (for Check connections). */
export async function verifyEmail(): Promise<{ ok: boolean; detail: string }> {
  const m = emailMethod();
  if (m === 'smtp') {
    try { await smtp().verify(); return { ok: true, detail: `Gmail/SMTP as ${emailFrom()}` }; }
    catch (e) { return { ok: false, detail: /Invalid login|535|BadCredentials/i.test((e as Error).message) ? 'Gmail refused the login: check SMTP_USER and the app password (SMTP_PASS).' : (e as Error).message }; }
  }
  if (m === 'resend') return { ok: true, detail: `Resend, from ${emailFrom()}` };
  return { ok: false, detail: 'Not set up' };
}

const app = () => process.env.APP_URL || process.env.URL || 'http://localhost:3000';

// Emails to the foundry stay off until HQ switches them on (Logins → Check connections → Email),
// so testing never sends them anything by accident. While off, the order history still records everything.
export const FOUNDRY_EMAIL_KEY = 'foundry_email_on';
export async function foundryEmailOn() {
  const [row] = await db.select().from(schema.settings).where(eq(schema.settings.key, FOUNDRY_EMAIL_KEY));
  return row?.value === '1';
}

export async function notifyFoundry(subject: string, body: string, path = '/f'): Promise<EmailResult> {
  if (!(await foundryEmailOn())) return { sent: false, reason: 'emails to the foundry are switched off (Logins → Check connections → Email)' };
  return sendEmail(process.env.FOUNDRY_NOTIFY_EMAIL, subject, `${body}\n\nOpen the order desk: ${app()}${path}`);
}

export const notifyHQ = (subject: string, body: string, path = '/hq') =>
  sendEmail(process.env.HQ_NOTIFY_EMAIL, subject, `${body}\n\nOpen the order desk: ${app()}${path}`);
