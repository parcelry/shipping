import { describe, expect, it } from 'vitest';
import { FastFreightAdapter, decimalToCents, mapMilestone } from '../../src/carriers/fastfreight';
import { buildCarrierRegistry } from '../../src/carriers/registry';
import { loadConfig } from '../../src/config';

const env = {
  DATABASE_URL: 'postgresql://shipping:shipping@localhost:5432/shipping',
  JWT_SECRET: 'dev-only-change-me',
  SERVICE_AUTH_SECRET: 'dev-only-change-me-too',
};

describe('carrier registry', () => {
  it('does not offer fastfreight unless enabled', () => {
    const registry = buildCarrierRegistry(loadConfig(env));
    expect(registry.list().map((c) => c.code)).toEqual(['northwind', 'velo']);
    expect(registry.forCarrier('fastfreight')).toBeNull();
    expect(registry.forCarrier('velo')?.name).toBe('sandbox');
  });
});

// The FastFreight test account was closed; these ran against their UAT
// environment. Re-enable together with SHIP-188.
describe.skip('FastFreightAdapter', () => {
  const adapter = new FastFreightAdapter({
    url: process.env.FASTFREIGHT_URL ?? 'https://uat.fastfreight.example/v2',
    apiKey: process.env.FASTFREIGHT_API_KEY ?? '',
    accountNumber: process.env.FASTFREIGHT_ACCOUNT ?? '',
  });

  it('converts decimal amounts to cents', () => {
    expect(decimalToCents('12.34')).toBe(1234);
    expect(decimalToCents('7')).toBe(700);
    expect(decimalToCents('0.295')).toBe(30);
  });

  it('maps milestones', () => {
    expect(mapMilestone('COLLECTED')).toBe('picked_up');
    expect(mapMilestone('pod')).toBe('delivered');
    expect(mapMilestone('SOMETHING_NEW')).toBe('unknown');
  });

  it('quotes road and air', async () => {
    const rates = await adapter.getRates({
      fromCountry: 'NL',
      toCountry: 'DE',
      toPostalCode: '10115',
      weightGrams: 2300,
      serviceLevel: 'standard',
    });
    expect(rates.map((r) => r.service).sort()).toEqual(['FF_AIR', 'FF_ROAD']);
  });

  it('books and cancels a consignment', async () => {
    const label = await adapter.purchaseLabel({
      carrier: 'fastfreight',
      service: 'FF_ROAD',
      reference: 'PO-TEST-1',
      shipTo: {
        name: 'Test Consignee',
        company: null,
        line1: 'Teststrasse 1',
        line2: null,
        city: 'Berlin',
        region: 'BE',
        postal_code: '10115',
        country: 'DE',
        phone: null,
        email: null,
      },
      weightGrams: 2300,
    });
    expect(label.trackingNumber).toBeTruthy();
    await adapter.voidLabel(label.labelId);
  });
});
