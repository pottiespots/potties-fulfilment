import { describe, it, expect } from 'vitest';
import { parseWebhook, templateParamCount, windowOpen } from './whatsapp-parse';

const wrap = (field: string, value: object) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field, value }] }] });

describe('WhatsApp webhook parsing', () => {
  it('reads a text message with the sender name', () => {
    const ev = parseWebhook(wrap('messages', {
      contacts: [{ profile: { name: 'Hennie' }, wa_id: '27821234567' }],
      messages: [{ from: '27821234567', id: 'wamid.1', timestamp: '1760000000', type: 'text', text: { body: 'Waar is my pot?' } }],
    }));
    expect(ev).toEqual([expect.objectContaining({ kind: 'message', id: 'wamid.1', waId: '27821234567', name: 'Hennie', direction: 'in', type: 'text', body: 'Waar is my pot?', echo: false })]);
  });
  it('reads images with caption and media id', () => {
    const [m] = parseWebhook(wrap('messages', { messages: [{ from: '1', id: 'w2', timestamp: '1', type: 'image', image: { id: 'MEDIA1', mime_type: 'image/jpeg', caption: 'Crack in lid' } }] }));
    expect(m).toMatchObject({ type: 'image', body: 'Crack in lid', mediaId: 'MEDIA1', mediaMime: 'image/jpeg' });
  });
  it('reads delivery statuses and errors', () => {
    const ev = parseWebhook(wrap('messages', { statuses: [{ id: 'wamid.9', status: 'failed', timestamp: '1', recipient_id: '27', errors: [{ code: 131047, title: 'Re-engagement message', error_data: { details: 'More than 24 hours have passed' } }] }] }));
    expect(ev[0]).toMatchObject({ kind: 'status', id: 'wamid.9', status: 'failed', error: 'Re-engagement message: More than 24 hours have passed' });
  });
  it('reads replies typed on the phone app (coexistence echoes)', () => {
    const [m] = parseWebhook(wrap('smb_message_echoes', { message_echoes: [{ from: 'BIZ', to: '27821234567', id: 'w3', timestamp: '1', type: 'text', text: { body: 'Sent today' } }] }));
    expect(m).toMatchObject({ waId: '27821234567', direction: 'out', echo: true, body: 'Sent today' });
  });
  it('ignores other payloads', () => { expect(parseWebhook({ object: 'page' })).toEqual([]); });
  it('counts template placeholders and the 24-hour window', () => {
    expect(templateParamCount('Hi {{1}}, order {{2}} shipped')).toBe(2);
    expect(templateParamCount('No params')).toBe(0);
    const now = new Date('2026-12-15T12:00:00Z');
    expect(windowOpen(new Date('2026-12-14T13:00:00Z'), now)).toBe(true);
    expect(windowOpen(new Date('2026-12-14T11:00:00Z'), now)).toBe(false);
    expect(windowOpen(null, now)).toBe(false);
  });
});
