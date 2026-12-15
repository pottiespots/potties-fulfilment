// Turns Meta WhatsApp Cloud API webhook payloads into simple events (pure, tested in whatsapp-parse.test.ts).

export type WaInbound = {
  kind: 'message'; id: string; waId: string; name: string | null; direction: 'in' | 'out'; type: string;
  body: string | null; mediaId: string | null; mediaMime: string | null; filename: string | null; replyTo: string | null; at: Date;
  echo: boolean; // sent from the WhatsApp Business app on the phone (coexistence)
};
export type WaStatus = { kind: 'status'; id: string; waId: string; status: string; error: string | null; at: Date };
export type WaEvent = WaInbound | WaStatus;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const when = (ts: unknown) => new Date(Number(ts) * 1000 || Date.now());

/** Text shown in the inbox for any message type. */
function describe(m: Json): { body: string | null; mediaId: string | null; mediaMime: string | null; filename: string | null } {
  const media = (k: string) => m[k] ? { mediaId: m[k].id ?? null, mediaMime: m[k].mime_type ?? null, filename: m[k].filename ?? null } : { mediaId: null, mediaMime: null, filename: null };
  switch (m.type) {
    case 'text': return { body: m.text?.body ?? '', ...media('none') };
    case 'image': case 'video': case 'document': case 'sticker':
      return { body: m[m.type]?.caption ?? null, ...media(m.type) };
    case 'audio': return { body: m.audio?.voice ? 'Voice note' : null, ...media('audio') };
    case 'location': {
      const l = m.location ?? {};
      return { body: [l.name, l.address, `${l.latitude},${l.longitude}`].filter(Boolean).join(' · '), ...media('none') };
    }
    case 'contacts': return { body: `Contact card: ${(m.contacts ?? []).map((c: Json) => c.name?.formatted_name).filter(Boolean).join(', ')}`, ...media('none') };
    case 'button': return { body: m.button?.text ?? null, ...media('none') };
    case 'interactive': return { body: m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? null, ...media('none') };
    case 'reaction': return { body: m.reaction?.emoji ? `Reacted ${m.reaction.emoji}` : 'Removed a reaction', ...media('none') };
    case 'template': return { body: m.template?.name ? `Template: ${m.template.name}` : null, ...media('none') };
    default: return { body: 'Message type not supported by the WhatsApp API (open WhatsApp to see it)', ...media('none') };
  }
}

export function parseWebhook(payload: Json): WaEvent[] {
  const out: WaEvent[] = [];
  if (payload?.object !== 'whatsapp_business_account') return out;
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      if (change.field === 'messages') {
        const names = new Map<string, string>((v.contacts ?? []).map((c: Json) => [String(c.wa_id), c.profile?.name ?? null]));
        for (const m of v.messages ?? []) {
          const waId = String(m.from);
          out.push({ kind: 'message', id: m.id, waId, name: names.get(waId) ?? null, direction: 'in', type: m.type ?? 'unsupported',
            ...describe(m), replyTo: m.context?.id ?? null, at: when(m.timestamp), echo: false });
        }
        for (const s of v.statuses ?? []) {
          const e = s.errors?.[0];
          out.push({ kind: 'status', id: s.id, waId: String(s.recipient_id), status: s.status,
            error: e ? [e.title, e.error_data?.details ?? e.message].filter(Boolean).join(': ') : null, at: when(s.timestamp) });
        }
      } else if (change.field === 'smb_message_echoes') {
        // Coexistence: a reply typed in the WhatsApp Business app on the phone.
        for (const m of v.message_echoes ?? []) {
          out.push({ kind: 'message', id: m.id, waId: String(m.to), name: null, direction: 'out', type: m.type ?? 'unsupported',
            ...describe(m), replyTo: m.context?.id ?? null, at: when(m.timestamp), echo: true });
        }
      }
    }
  }
  return out;
}

/** Placeholders in a template body: "Hi {{1}}, order {{2}}" -> 2 */
export const templateParamCount = (text: string | null | undefined) =>
  Math.max(0, ...[...(text ?? '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])));

/** True while WhatsApp still allows a free-form reply (24 hours after the customer's last message). */
export const windowOpen = (lastInboundAt: Date | null | undefined, now = new Date()) =>
  !!lastInboundAt && now.getTime() - lastInboundAt.getTime() < 24 * 3600e3;
