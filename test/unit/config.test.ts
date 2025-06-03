import { describe, expect, it } from 'vitest';
import { loadConfig, loadSandboxConfig, originCountry } from '../../src/config';

const BASE = {
  DATABASE_URL: 'postgresql://shipping:shipping@localhost:5432/shipping',
  JWT_SECRET: 'dev-only-change-me',
  SERVICE_AUTH_SECRET: 'dev-only-change-me-too',
};

describe('loadConfig', () => {
  it('applies defaults', () => {
    const cfg = loadConfig(BASE);
    expect(cfg.port).toBe(3000);
    expect(cfg.trackingPollSeconds).toBe(10);
    expect(cfg.coreApiUrl).toBe('http://core-api:8000');
    expect(cfg.inventoryUrl).toBe('http://inventory:8080');
    expect(cfg.carriers.sandbox.url).toBe('http://carrier-sandbox:3900');
    expect(cfg.carriers.fastfreight.enabled).toBe(false);
    expect(cfg.labelMaxAttempts).toBe(5);
    expect(cfg.fallbackUnitWeightGrams).toBe(500);
  });

  it('requires the secrets and the database', () => {
    expect(() => loadConfig({ ...BASE, DATABASE_URL: undefined })).toThrowError(/DATABASE_URL/);
    expect(() => loadConfig({ ...BASE, JWT_SECRET: '' })).toThrowError(/JWT_SECRET/);
    expect(() => loadConfig({ ...BASE, SERVICE_AUTH_SECRET: undefined })).toThrowError(/SERVICE_AUTH_SECRET/);
  });

  it('reads the carrier sandbox url, trimming trailing slashes', () => {
    expect(loadConfig({ ...BASE, CARRIER_SANDBOX_URL: 'http://sandbox:3900/' }).carriers.sandbox.url).toBe('http://sandbox:3900');
  });

  it('still honours CARRIER_API_URL when the new name is not set', () => {
    expect(loadConfig({ ...BASE, CARRIER_API_URL: 'http://old:3900' }).carriers.sandbox.url).toBe('http://old:3900');
    expect(
      loadConfig({ ...BASE, CARRIER_API_URL: 'http://old:3900', CARRIER_SANDBOX_URL: 'http://new:3900' }).carriers.sandbox.url,
    ).toBe('http://new:3900');
  });

  it('rejects junk numbers', () => {
    expect(() => loadConfig({ ...BASE, PORT: 'abc' })).toThrowError(/PORT/);
    expect(() => loadConfig({ ...BASE, TRACKING_POLL_SECONDS: '-1' })).toThrowError(/TRACKING_POLL_SECONDS/);
  });

  it('parses the fastfreight flag', () => {
    expect(loadConfig({ ...BASE, FASTFREIGHT_ENABLED: 'true' }).carriers.fastfreight.enabled).toBe(true);
    expect(loadConfig({ ...BASE, FASTFREIGHT_ENABLED: '0' }).carriers.fastfreight.enabled).toBe(false);
  });
});

describe('loadSandboxConfig', () => {
  it('applies defaults', () => {
    expect(loadSandboxConfig({})).toMatchObject({ port: 3900, pickupSeconds: 15, transitSeconds: 45, deliverySeconds: 120 });
  });
  it('rejects timelines that go backwards', () => {
    expect(() => loadSandboxConfig({ SANDBOX_PICKUP_SECONDS: '60', SANDBOX_TRANSIT_SECONDS: '30' })).toThrowError();
  });
});

describe('originCountry', () => {
  it('maps warehouses to countries', () => {
    expect(originCountry('AMS1', 'NL')).toBe('NL');
    expect(originCountry('lej1', 'NL')).toBe('DE');
    expect(originCountry('XXX9', 'NL')).toBe('NL');
    expect(originCountry(null, 'BE')).toBe('BE');
  });
});
