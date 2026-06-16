import { CarrierRegistry } from '../carriers/registry';
import { ShipmentRepository } from '../db/repository';
import { Logger, errInfo } from '../logger';
import { ShipmentService } from '../shipments/service';

const BATCH = 200;

/**
 * Asks the carrier where every open shipment is. Runs for `label_created`
 * shipments as well: the carrier can scan a parcel before inventory has
 * committed the reservation, and that scan must not be lost.
 */
export async function pollTracking(
  repo: ShipmentRepository,
  carriers: CarrierRegistry,
  service: ShipmentService,
  log: Logger,
): Promise<number> {
  const shipments = await repo.listTrackable(BATCH);
  let moved = 0;
  for (const shipment of shipments) {
    if (!shipment.trackingNumber || !shipment.carrier) continue;
    const adapter = carriers.forCarrier(shipment.carrier);
    if (!adapter) {
      // carrier disabled after the label was bought
      log.warn({ shipmentId: shipment.id, carrier: shipment.carrier }, 'no adapter for carrier, cannot track');
      continue;
    }
    try {
      const tracking = await adapter.getTracking(shipment.trackingNumber);
      const steps = await service.applyTracking(shipment.id, tracking);
      if (steps.length > 0) {
        moved++;
        log.info({ shipmentId: shipment.id, carrierStatus: tracking.status, steps }, 'shipment advanced');
      }
    } catch (err) {
      log.warn({ shipmentId: shipment.id, trackingNumber: shipment.trackingNumber, err: errInfo(err) }, 'tracking poll failed');
    }
  }
  return moved;
}
