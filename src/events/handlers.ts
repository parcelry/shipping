import { ShipmentService } from '../shipments/service';
import { EventHandler } from './consumer';

export function buildHandlers(service: ShipmentService): Record<string, EventHandler> {
  return {
    'order.confirmed': (env) => service.handleOrderConfirmed(env),
    'order.cancelled': (env) => service.handleOrderCancelled(env),
    'reservation.committed': (env) => service.handleReservationCommitted(env),
  };
}
