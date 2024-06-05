import { ShipmentRepository } from '../db/repository';
import { Logger } from '../logger';
import { ShipmentService } from '../shipments/service';

/**
 * Retries label purchases for shipments stuck in `pending`. The service
 * counts attempts and flips the shipment to `exception` when they run out.
 */
export async function retryLabels(repo: ShipmentRepository, service: ShipmentService, log: Logger): Promise<number> {
  const due = await repo.listDueLabelRetries(50);
  for (const shipment of due) {
    log.info({ shipmentId: shipment.id, attempts: shipment.labelAttempts }, 'retrying label purchase');
    await service.purchaseLabel(shipment.id);
  }
  return due.length;
}
