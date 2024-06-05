import { ConfirmChannel } from 'amqplib';
import { ShipmentRepository } from '../db/repository';
import { Logger } from '../logger';
import { EVENTS_EXCHANGE } from './broker';
import { encodeEnvelope } from './envelope';

const BATCH_SIZE = 50;

/**
 * Publishes outbox rows in insertion order. Rows are marked published only
 * after the broker confirmed them, in the same transaction that holds their
 * row locks, so a crash re-publishes instead of losing events (consumers
 * dedupe on the envelope id).
 */
export class OutboxPublisher {
  constructor(
    private readonly repo: ShipmentRepository,
    private readonly channel: ConfirmChannel,
    private readonly log: Logger,
  ) {}

  /** Returns the number of events published. */
  async drain(): Promise<number> {
    let total = 0;
    for (;;) {
      const count = await this.publishBatch();
      total += count;
      if (count < BATCH_SIZE) return total;
    }
  }

  private async publishBatch(): Promise<number> {
    return this.repo.tx(async (db) => {
      const rows = await this.repo.lockUnpublished(db, BATCH_SIZE);
      if (rows.length === 0) return 0;
      for (const row of rows) {
        this.channel.publish(EVENTS_EXCHANGE, row.eventType, encodeEnvelope(row.payload), {
          persistent: true,
          contentType: 'application/json',
          messageId: row.eventId,
          type: row.eventType,
          timestamp: Math.floor(Date.now() / 1000),
        });
      }
      await this.channel.waitForConfirms();
      await this.repo.markPublished(
        db,
        rows.map((r) => r.id),
      );
      for (const row of rows) {
        this.log.info({ eventId: row.eventId, type: row.eventType }, 'event published');
      }
      return rows.length;
    });
  }
}
