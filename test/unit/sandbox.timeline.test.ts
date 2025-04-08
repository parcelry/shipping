import { describe, expect, it } from 'vitest';
import { statusAt, timelineAt } from '../../src/sandbox/timeline';
import { decodeTrackingNumber, encodeTrackingNumber, labelIdFor, trackingNumberForLabel } from '../../src/sandbox/trackingNumber';

const cfg = { pickupSeconds: 15, transitSeconds: 45, deliverySeconds: 120 };
const t0 = new Date('2026-09-14T08:00:00Z');
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

describe('timeline', () => {
  it('starts at label_created', () => {
    expect(statusAt(t0, at(0), cfg)).toBe('label_created');
    expect(statusAt(t0, at(14), cfg)).toBe('label_created');
  });

  it('moves through the stages measured from purchase', () => {
    expect(statusAt(t0, at(15), cfg)).toBe('picked_up');
    expect(statusAt(t0, at(44), cfg)).toBe('picked_up');
    expect(statusAt(t0, at(45), cfg)).toBe('in_transit');
    expect(statusAt(t0, at(119), cfg)).toBe('in_transit');
    expect(statusAt(t0, at(120), cfg)).toBe('delivered');
    expect(statusAt(t0, at(86_400), cfg)).toBe('delivered');
  });

  it('lists every event so far with its own timestamp', () => {
    const events = timelineAt(t0, at(60), cfg, { destination: 'Utrecht, NL' });
    expect(events.map((e) => e.status)).toEqual(['label_created', 'picked_up', 'in_transit']);
    expect(events.map((e) => e.occurred_at)).toEqual([at(0).toISOString(), at(15).toISOString(), at(45).toISOString()]);
  });

  it('uses the destination when it is known', () => {
    expect(timelineAt(t0, at(500), cfg, { destination: 'Utrecht, NL' }).at(-1)).toMatchObject({
      status: 'delivered',
      location: 'Utrecht, NL',
    });
    expect(timelineAt(t0, at(500), cfg).at(-1)?.location).toBe('Destination');
  });

  it('has nothing before the purchase', () => {
    expect(timelineAt(t0, at(-5), cfg)).toEqual([]);
    expect(statusAt(t0, at(-5), cfg)).toBeNull();
  });

  it('stops at the void', () => {
    const events = timelineAt(t0, at(500), cfg, { voidedAt: at(5) });
    expect(events.map((e) => e.status)).toEqual(['label_created', 'voided']);
    expect(statusAt(t0, at(500), cfg, { voidedAt: at(5) })).toBe('voided');
  });

  it('is the same for any two observers', () => {
    expect(timelineAt(t0, at(200), cfg)).toEqual(timelineAt(t0, at(200), cfg));
  });
});

describe('tracking numbers', () => {
  it('round-trips carrier and purchase time', () => {
    const tn = encodeTrackingNumber('northwind', new Date('2026-09-14T08:00:00.700Z'));
    expect(tn).toMatch(/^NW[0-9A-Z]{14}$/);
    expect(decodeTrackingNumber(tn)).toEqual({ carrier: 'northwind', purchasedAt: new Date('2026-09-14T08:00:00Z') });
    expect(decodeTrackingNumber(encodeTrackingNumber('velo', t0))?.carrier).toBe('velo');
  });

  it('is deterministic for a given suffix', () => {
    expect(encodeTrackingNumber('velo', t0, 'abc123')).toBe(encodeTrackingNumber('velo', t0, 'ABC123'));
  });

  it('generates distinct numbers within the same second', () => {
    const numbers = new Set(Array.from({ length: 50 }, () => encodeTrackingNumber('northwind', t0)));
    expect(numbers.size).toBe(50);
  });

  it('accepts lower case', () => {
    const tn = encodeTrackingNumber('northwind', t0);
    expect(decodeTrackingNumber(tn.toLowerCase())).not.toBeNull();
  });

  it('rejects numbers with a bad check character or shape', () => {
    const tn = encodeTrackingNumber('northwind', t0, 'abc123');
    const last = tn.slice(-1) === 'A' ? 'B' : 'A';
    expect(decodeTrackingNumber(tn.slice(0, -1) + last)).toBeNull();
    expect(decodeTrackingNumber('NW123')).toBeNull();
    expect(decodeTrackingNumber('1Z999AA10123456784')).toBeNull();
    expect(decodeTrackingNumber('')).toBeNull();
  });

  it('refuses unknown carriers', () => {
    expect(() => encodeTrackingNumber('acme', t0)).toThrowError(/unknown carrier/);
  });

  it('maps label ids to tracking numbers and back', () => {
    const tn = encodeTrackingNumber('velo', t0);
    expect(trackingNumberForLabel(labelIdFor(tn))).toBe(tn);
    expect(trackingNumberForLabel('nope')).toBeNull();
  });
});
