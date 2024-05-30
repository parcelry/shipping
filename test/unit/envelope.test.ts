import { describe, expect, it } from 'vitest';
import { EnvelopeError, decodeEnvelope, encodeEnvelope, newEnvelope } from '../../src/events/envelope';

describe('newEnvelope / encodeEnvelope', () => {
  it('builds a v2 envelope', () => {
    const env = newEnvelope('shipment.shipped', { shipment_id: 's1' }, 'corr-1', new Date('2026-12-01T10:00:00Z'));
    expect(env).toMatchObject({
      type: 'shipment.shipped',
      version: 2,
      occurred_at: '2026-12-01T10:00:00.000Z',
      source: 'shipping',
      correlation_id: 'corr-1',
      data: { shipment_id: 's1' },
    });
    expect(env.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('emits only the v2 keys on the wire', () => {
    const wire = JSON.parse(encodeEnvelope(newEnvelope('shipment.voided', { shipment_id: 's1' })).toString());
    expect(Object.keys(wire).sort()).toEqual(['correlation_id', 'data', 'id', 'occurred_at', 'source', 'type', 'version']);
    expect(wire.correlation_id).toBeNull();
  });

  it('gives every event its own id', () => {
    expect(newEnvelope('a', {}).id).not.toEqual(newEnvelope('a', {}).id);
  });
});

describe('decodeEnvelope', () => {
  it('round-trips its own output', () => {
    const env = newEnvelope('shipment.created', { shipment_id: 's1', cost_cents: 495 }, 'c-9');
    expect(decodeEnvelope(encodeEnvelope(env))).toEqual(env);
  });

  it('reads an envelope that carries both v1 and v2 keys', () => {
    const env = decodeEnvelope(
      JSON.stringify({
        id: 'e1',
        type: 'order.confirmed',
        version: 2,
        occurred_at: '2026-12-01T10:00:00Z',
        source: 'core-api',
        correlation_id: null,
        data: { order_id: 'o1' },
        event: 'order.confirmed',
        timestamp: 1796119200.5,
        payload: { order_id: 'o1' },
      }),
    );
    expect(env.type).toBe('order.confirmed');
    expect(env.data).toEqual({ order_id: 'o1' });
    expect(env.occurred_at).toBe('2026-12-01T10:00:00Z');
    expect(env.source).toBe('core-api');
  });

  it('reads a v1-only envelope', () => {
    const env = decodeEnvelope(JSON.stringify({ id: 'e2', event: 'order.cancelled', timestamp: 1796119200, payload: { order_id: 'o2' } }));
    expect(env).toMatchObject({
      id: 'e2',
      type: 'order.cancelled',
      version: 1,
      source: 'unknown',
      correlation_id: null,
      data: { order_id: 'o2' },
    });
    expect(env.occurred_at).toBe(new Date(1796119200 * 1000).toISOString());
  });

  it('tolerates unknown keys and missing data', () => {
    const env = decodeEnvelope(Buffer.from(JSON.stringify({ id: 'e3', type: 'x.y', trace: { a: 1 } })));
    expect(env.data).toEqual({});
  });

  it.each([
    ['not json', 'not valid JSON'],
    ['[1,2]', 'not a JSON object'],
    ['{"id":"e"}', 'no type'],
    ['{"type":"a.b"}', 'no id'],
    ['{"id":"e","type":"a.b","data":[1]}', 'not an object'],
  ])('rejects %s', (body, message) => {
    expect(() => decodeEnvelope(body)).toThrowError(EnvelopeError);
    expect(() => decodeEnvelope(body)).toThrowError(message);
  });
});
