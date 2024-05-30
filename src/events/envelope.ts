import { randomUUID } from 'crypto';

export const ENVELOPE_VERSION = 2;
export const EVENT_SOURCE = 'shipping';

export interface Envelope<T = Record<string, unknown>> {
  id: string;
  type: string;
  version: number;
  occurred_at: string;
  source: string;
  correlation_id: string | null;
  data: T;
}

export class EnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvelopeError';
  }
}

export function newEnvelope<T>(type: string, data: T, correlationId: string | null = null, now: Date = new Date()): Envelope<T> {
  return {
    id: randomUUID(),
    type,
    version: ENVELOPE_VERSION,
    occurred_at: now.toISOString(),
    source: EVENT_SOURCE,
    correlation_id: correlationId,
    data,
  };
}

export function encodeEnvelope(envelope: Envelope<unknown>): Buffer {
  return Buffer.from(JSON.stringify(envelope), 'utf8');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Decodes a message body. Publishers on parcelry-common still send the v1
 * keys (`event`, `payload`, `timestamp`) next to the v2 ones, and a few old
 * producers send only those, so both spellings are accepted.
 */
export function decodeEnvelope(body: Buffer | string): Envelope {
  let raw: unknown;
  try {
    raw = JSON.parse(typeof body === 'string' ? body : body.toString('utf8'));
  } catch {
    throw new EnvelopeError('message body is not valid JSON');
  }
  if (!isObject(raw)) throw new EnvelopeError('message body is not a JSON object');

  const type = raw.type ?? raw.event;
  if (typeof type !== 'string' || type === '') throw new EnvelopeError('envelope has no type');

  const id = raw.id;
  if (typeof id !== 'string' || id === '') throw new EnvelopeError('envelope has no id');

  const data = raw.data ?? raw.payload ?? {};
  if (!isObject(data)) throw new EnvelopeError('envelope data is not an object');

  let occurredAt: string;
  if (typeof raw.occurred_at === 'string') {
    occurredAt = raw.occurred_at;
  } else if (typeof raw.timestamp === 'number') {
    occurredAt = new Date(raw.timestamp * 1000).toISOString();
  } else {
    occurredAt = new Date().toISOString();
  }

  return {
    id,
    type,
    version: typeof raw.version === 'number' ? raw.version : 1,
    occurred_at: occurredAt,
    source: typeof raw.source === 'string' ? raw.source : 'unknown',
    correlation_id: typeof raw.correlation_id === 'string' ? raw.correlation_id : null,
    data,
  };
}
