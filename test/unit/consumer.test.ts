import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { ATTEMPT_HEADER, EventConsumer, MAX_DELIVERIES, attemptOf, onFailure } from '../../src/events/consumer';
import { encodeEnvelope, newEnvelope } from '../../src/events/envelope';

describe('attemptOf', () => {
  it('defaults to the first attempt', () => {
    expect(attemptOf(undefined)).toBe(1);
    expect(attemptOf({})).toBe(1);
    expect(attemptOf({ [ATTEMPT_HEADER]: 'junk' })).toBe(1);
  });
  it('reads our header', () => {
    expect(attemptOf({ [ATTEMPT_HEADER]: 3 })).toBe(3);
    expect(attemptOf({ [ATTEMPT_HEADER]: '4' })).toBe(4);
  });
});

describe('onFailure', () => {
  it('retries with backoff below the limit', () => {
    expect(onFailure(1)).toEqual({ action: 'retry', nextAttempt: 2, delayMs: 250 });
    expect(onFailure(4)).toEqual({ action: 'retry', nextAttempt: 5, delayMs: 2000 });
  });
  it('dead-letters on the last delivery', () => {
    expect(onFailure(MAX_DELIVERIES)).toEqual({ action: 'dead-letter' });
    expect(onFailure(MAX_DELIVERIES + 3)).toEqual({ action: 'dead-letter' });
  });
});

function fakeChannel() {
  let deliver: (msg: unknown) => void = () => undefined;
  const channel = {
    prefetch: vi.fn(async () => undefined),
    consume: vi.fn(async (_queue: string, cb: (msg: unknown) => void) => {
      deliver = cb;
      return { consumerTag: 'ctag' };
    }),
    cancel: vi.fn(async () => undefined),
    ack: vi.fn(),
    nack: vi.fn(),
    sendToQueue: vi.fn(),
  };
  return { channel, deliver: (msg: unknown) => deliver(msg) };
}

function message(content: Buffer, headers: Record<string, unknown> = {}) {
  return { content, fields: { routingKey: 'order.confirmed' }, properties: { headers, contentType: 'application/json' } };
}

const log = pino({ level: 'silent' });
const settle = () => new Promise((r) => setTimeout(r, 20));

describe('EventConsumer', () => {
  it('acks after the handler succeeded', async () => {
    const { channel, deliver } = fakeChannel();
    const handler = vi.fn(async () => undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const consumer = new EventConsumer(channel as any, { 'order.confirmed': handler }, log);
    await consumer.start();
    const env = newEnvelope('order.confirmed', { order_id: 'o1' });
    deliver(message(encodeEnvelope(env)));
    await settle();
    expect(handler).toHaveBeenCalledWith(env);
    expect(channel.ack).toHaveBeenCalledTimes(1);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('acks events it has no handler for', async () => {
    const { channel, deliver } = fakeChannel();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const consumer = new EventConsumer(channel as any, {}, log);
    await consumer.start();
    deliver(message(encodeEnvelope(newEnvelope('stock.low', {}))));
    await settle();
    expect(channel.ack).toHaveBeenCalledTimes(1);
  });

  it('dead-letters garbage without calling a handler', async () => {
    const { channel, deliver } = fakeChannel();
    const handler = vi.fn(async () => undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const consumer = new EventConsumer(channel as any, { 'order.confirmed': handler }, log);
    await consumer.start();
    deliver(message(Buffer.from('{{{')));
    await settle();
    expect(handler).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(expect.anything(), false, false);
  });

  it('puts a failed event back on the queue with the attempt count', async () => {
    const { channel, deliver } = fakeChannel();
    const handler = vi.fn(async () => {
      throw new Error('boom');
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const consumer = new EventConsumer(channel as any, { 'order.confirmed': handler }, log);
    await consumer.start();
    const body = encodeEnvelope(newEnvelope('order.confirmed', {}));
    deliver(message(body));
    await new Promise((r) => setTimeout(r, 350));
    expect(channel.sendToQueue).toHaveBeenCalledWith(
      'shipping.events',
      body,
      expect.objectContaining({ persistent: true, headers: { [ATTEMPT_HEADER]: 2 } }),
    );
    expect(channel.ack).toHaveBeenCalledTimes(1);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('dead-letters after the fifth failed delivery', async () => {
    const { channel, deliver } = fakeChannel();
    const handler = vi.fn(async () => {
      throw new Error('boom');
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const consumer = new EventConsumer(channel as any, { 'order.confirmed': handler }, log);
    await consumer.start();
    deliver(message(encodeEnvelope(newEnvelope('order.confirmed', {})), { [ATTEMPT_HEADER]: MAX_DELIVERIES }));
    await settle();
    expect(channel.sendToQueue).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(expect.anything(), false, false);
  });

  it('waits for in-flight handlers on stop', async () => {
    const { channel, deliver } = fakeChannel();
    let finished = false;
    const handler = async () => {
      await new Promise((r) => setTimeout(r, 100));
      finished = true;
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const consumer = new EventConsumer(channel as any, { 'order.confirmed': handler }, log);
    await consumer.start();
    deliver(message(encodeEnvelope(newEnvelope('order.confirmed', {}))));
    await consumer.stop();
    expect(finished).toBe(true);
    expect(channel.cancel).toHaveBeenCalledWith('ctag');
  });
});
