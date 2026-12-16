import { describe, expect, it } from 'vitest';
import { buildCustomers, matchesCustomer, type CrmOrder, type CrmChat } from './crm-core';

const o = (id: string, p: Partial<CrmOrder>): CrmOrder => ({ id, name: `#PT${id}`, placedAt: new Date(`2026-12-0${id}T10:00:00Z`), stage: 'DELIVERED', customerName: 'Anna Smit', email: null, phone: null, city: 'Pretoria', province: null, ...p });
const chat = (waId: string, p: Partial<CrmChat> = {}): CrmChat => ({ waId, name: 'Anna', orderId: null, lastMessageAt: new Date('2026-12-09T10:00:00Z'), lastInboundAt: null, lastDirection: 'in', lastPreview: 'hi', unread: 1, archived: false, ...p });

describe('buildCustomers', () => {
  it('merges orders by phone in any format, and email-only orders into the same customer', () => {
    const cs = buildCustomers([
      o('1', { phone: '082 123 4567', email: 'Anna@X.com' }),
      o('2', { phone: '+27821234567' }),
      o('3', { email: 'anna@x.com' }),
    ], []);
    expect(cs).toHaveLength(1);
    expect(cs[0].key).toBe('p:27821234567');
    expect(cs[0].orders.map((x) => x.id)).toEqual(['3', '2', '1']);
    expect(cs[0].emails).toEqual(['anna@x.com']);
  });

  it('attaches the WhatsApp chat and flags customers waiting for a reply', () => {
    const cs = buildCustomers([o('1', { phone: '0821234567', stage: 'MANUFACTURING' })], [chat('27821234567'), chat('27830000000', { name: 'New lead' })]);
    const anna = cs.find((c) => c.key === 'p:27821234567')!;
    expect(anna.chat?.waId).toBe('27821234567');
    expect(anna.waiting).toBe(true);
    expect(anna.openOrders).toBe(1);
    const lead = cs.find((c) => c.key === 'p:27830000000')!;
    expect(lead.orders).toHaveLength(0);
    expect(lead.name).toBe('New lead');
  });

  it('keeps customers with neither phone nor email separate', () => {
    expect(buildCustomers([o('1', {}), o('2', {})], [])).toHaveLength(2);
  });

  it('sorts by latest activity, chats included', () => {
    const cs = buildCustomers([o('1', { phone: '0821111111' }), o('5', { phone: '0822222222' })], [chat('27821111111', { lastMessageAt: new Date('2026-12-10T00:00:00Z') })]);
    expect(cs[0].waId).toBe('27821111111');
  });
});

describe('matchesCustomer', () => {
  const [c] = buildCustomers([o('1', { phone: '0821234567', email: 'anna@x.com' })], []);
  it('finds by name, local or international number, email and order', () => {
    for (const q of ['anna', '082 123', '27821234', 'anna@x', '#pt1', 'pretoria']) expect(matchesCustomer(c, q)).toBe(true);
    expect(matchesCustomer(c, 'zzz')).toBe(false);
  });
});
