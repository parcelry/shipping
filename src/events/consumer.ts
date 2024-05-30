import { Channel, ConsumeMessage } from 'amqplib';
import { Logger, errInfo } from '../logger';
import { QUEUE } from './broker';
import { Envelope, EnvelopeError, decodeEnvelope } from './envelope';

export const MAX_DELIVERIES = 5;
export const ATTEMPT_HEADER = 'x-attempt';

export type EventHandler = (envelope: Envelope) => Promise<void>;

export type FailureAction = { action: 'retry'; nextAttempt: number; delayMs: number } | { action: 'dead-letter' };

/** Which delivery this is, from our own header (x-death is not set on requeue). */
export function attemptOf(headers: Record<string, unknown> | undefined): number {
  const raw = headers?.[ATTEMPT_HEADER];
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

export function onFailure(attempt: number, maxDeliveries: number = MAX_DELIVERIES): FailureAction {
  if (attempt >= maxDeliveries) return { action: 'dead-letter' };
  return { action: 'retry', nextAttempt: attempt + 1, delayMs: Math.min(250 * 2 ** (attempt - 1), 2000) };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class EventConsumer {
  private consumerTag: string | null = null;
  private inFlight = 0;
  private stopping = false;

  constructor(
    private readonly channel: Channel,
    private readonly handlers: Record<string, EventHandler>,
    private readonly log: Logger,
    private readonly prefetch = 5,
  ) {}

  async start(): Promise<void> {
    await this.channel.prefetch(this.prefetch);
    const ok = await this.channel.consume(QUEUE, (msg) => {
      if (msg) void this.onMessage(msg);
    });
    this.consumerTag = ok.consumerTag;
    this.log.info({ queue: QUEUE, events: Object.keys(this.handlers) }, 'consuming');
  }

  /** Stops taking messages and waits for the ones in progress. */
  async stop(timeoutMs = 10_000): Promise<void> {
    this.stopping = true;
    if (this.consumerTag) {
      await this.channel.cancel(this.consumerTag).catch(() => undefined);
      this.consumerTag = null;
    }
    const deadline = Date.now() + timeoutMs;
    while (this.inFlight > 0 && Date.now() < deadline) {
      await sleep(50);
    }
  }

  private async onMessage(msg: ConsumeMessage): Promise<void> {
    this.inFlight++;
    try {
      await this.process(msg);
    } catch (err) {
      // ack/nack on a dead channel; the broker redelivers after reconnect
      this.log.error({ err: errInfo(err) }, 'failed to settle message');
    } finally {
      this.inFlight--;
    }
  }

  private async process(msg: ConsumeMessage): Promise<void> {
    let envelope: Envelope;
    try {
      envelope = decodeEnvelope(msg.content);
    } catch (err) {
      const reason = err instanceof EnvelopeError ? err.message : 'undecodable message';
      this.log.error({ routingKey: msg.fields.routingKey, reason }, 'dead-lettering malformed message');
      this.channel.nack(msg, false, false);
      return;
    }

    const handler = this.handlers[envelope.type];
    if (!handler) {
      this.log.debug({ type: envelope.type, eventId: envelope.id }, 'no handler, dropping');
      this.channel.ack(msg);
      return;
    }

    const attempt = attemptOf(msg.properties.headers);
    const log = this.log.child({ eventId: envelope.id, type: envelope.type, correlationId: envelope.correlation_id });
    try {
      await handler(envelope);
      this.channel.ack(msg);
      log.debug({ attempt }, 'event handled');
    } catch (err) {
      const decision = onFailure(attempt);
      if (decision.action === 'dead-letter' || this.stopping) {
        if (decision.action === 'dead-letter') {
          log.error({ attempt, err: errInfo(err) }, 'handler failed, dead-lettering');
          this.channel.nack(msg, false, false);
        } else {
          this.channel.nack(msg, false, true);
        }
        return;
      }
      log.warn({ attempt, err: errInfo(err) }, 'handler failed, redelivering');
      await sleep(decision.delayMs);
      // Straight back onto our own queue so other services' queues do not
      // see the event twice.
      this.channel.sendToQueue(QUEUE, msg.content, {
        persistent: true,
        contentType: msg.properties.contentType || 'application/json',
        messageId: msg.properties.messageId,
        correlationId: msg.properties.correlationId,
        headers: { ...(msg.properties.headers ?? {}), [ATTEMPT_HEADER]: decision.nextAttempt },
      });
      this.channel.ack(msg);
    }
  }
}
