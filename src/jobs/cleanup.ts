import { ShipmentRepository } from '../db/repository';
import { Logger } from '../logger';

const OUTBOX_RETENTION_DAYS = 7;
const PROCESSED_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function cleanup(repo: ShipmentRepository, log: Logger, now: Date = new Date()): Promise<void> {
  const outbox = await repo.deletePublishedBefore(new Date(now.getTime() - OUTBOX_RETENTION_DAYS * DAY_MS));
  const processed = await repo.deleteProcessedBefore(new Date(now.getTime() - PROCESSED_RETENTION_DAYS * DAY_MS));
  if (outbox > 0 || processed > 0) {
    log.info({ outbox, processed }, 'cleaned up old rows');
  }
}
