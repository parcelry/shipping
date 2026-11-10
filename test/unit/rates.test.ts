import { describe, expect, it } from 'vitest';
import { EXPRESS_MAX_DAYS, satisfiesServiceLevel, selectRate } from '../../src/carriers/rates';
import { Rate } from '../../src/carriers/types';

function rate(carrier: string, service: string, amountCents: number, estimatedDays: number): Rate {
  return { adapter: 'sandbox', carrier, service, amountCents, currency: 'EUR', estimatedDays };
}

const RATES: Rate[] = [
  rate('northwind', 'ground', 895, 4),
  rate('northwind', 'express', 1695, 2),
  rate('velo', 'economy', 795, 5),
  rate('velo', 'priority', 1590, 1),
];

describe('selectRate', () => {
  it('picks the cheapest rate for standard', () => {
    expect(selectRate(RATES, { serviceLevel: 'standard' })).toMatchObject({ carrier: 'velo', service: 'economy' });
  });

  it('only considers fast enough services for express', () => {
    expect(selectRate(RATES, { serviceLevel: 'express' })).toMatchObject({ carrier: 'velo', service: 'priority' });
  });

  it('rejects an "express" product that is too slow for the lane', () => {
    const slow = [rate('northwind', 'express', 900, EXPRESS_MAX_DAYS + 1), rate('velo', 'priority', 4200, 2)];
    expect(selectRate(slow, { serviceLevel: 'express' })).toMatchObject({ carrier: 'velo' });
  });

  it('honours the preferred carrier even when it is more expensive', () => {
    expect(selectRate(RATES, { serviceLevel: 'standard', preferredCarrier: 'northwind' })).toMatchObject({
      carrier: 'northwind',
      service: 'ground',
    });
    expect(selectRate(RATES, { serviceLevel: 'express', preferredCarrier: 'Northwind' })).toMatchObject({
      carrier: 'northwind',
      service: 'express',
    });
  });

  it('falls back to the cheapest when the preferred carrier has no eligible rate', () => {
    const rates = [rate('northwind', 'ground', 895, 4), rate('velo', 'priority', 1590, 1)];
    expect(selectRate(rates, { serviceLevel: 'express', preferredCarrier: 'northwind' })).toMatchObject({ carrier: 'velo' });
    expect(selectRate(RATES, { serviceLevel: 'standard', preferredCarrier: 'acme' })).toMatchObject({ carrier: 'velo' });
  });

  it('breaks price ties on transit time, then carrier name', () => {
    const tie = [rate('velo', 'economy', 800, 5), rate('northwind', 'ground', 800, 3), rate('aardvark', 'slow', 800, 5)];
    expect(selectRate(tie, { serviceLevel: 'standard' })).toMatchObject({ carrier: 'northwind' });
    expect(selectRate([tie[0], tie[2]], { serviceLevel: 'standard' })).toMatchObject({ carrier: 'aardvark' });
  });

  it('returns null without eligible rates', () => {
    expect(selectRate([], { serviceLevel: 'standard' })).toBeNull();
    expect(selectRate([rate('northwind', 'ground', 895, 4)], { serviceLevel: 'express' })).toBeNull();
  });

  it('ignores rates with a broken amount', () => {
    const rates = [rate('velo', 'economy', Number.NaN, 5), rate('northwind', 'ground', 895, 4)];
    expect(selectRate(rates, { serviceLevel: 'standard' })).toMatchObject({ carrier: 'northwind' });
  });

  it('does not reorder the input', () => {
    const input = [...RATES];
    selectRate(input, { serviceLevel: 'standard' });
    expect(input).toEqual(RATES);
  });
});

describe('satisfiesServiceLevel', () => {
  it('accepts anything for standard', () => {
    expect(satisfiesServiceLevel(rate('velo', 'economy', 1, 30), 'standard')).toBe(true);
  });
  it('needs express within the express window', () => {
    expect(satisfiesServiceLevel(rate('velo', 'priority', 1, EXPRESS_MAX_DAYS), 'express')).toBe(true);
    expect(satisfiesServiceLevel(rate('velo', 'priority', 1, EXPRESS_MAX_DAYS + 1), 'express')).toBe(false);
  });
});
