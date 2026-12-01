import { ShipmentStatus } from '../types';

export interface ReservationRef {
  reservationId: string | null;
  warehouseCode: string | null;
}

interface ReservationSource {
  reservation_id?: string | null;
  warehouse_code?: string | null;
}

/**
 * The reservation a shipment should use. core-api's order wins when it names
 * one: core-api re-reserves and confirms an order again after its reservation
 * expired, so an `order.confirmed` handled late can carry a reservation that
 * no longer exists. The event is used when core-api did not answer.
 */
export function resolveReservation(order: ReservationSource | null, event: ReservationSource): ReservationRef {
  if (order?.reservation_id) {
    return { reservationId: order.reservation_id, warehouseCode: order.warehouse_code ?? event.warehouse_code ?? null };
  }
  return {
    reservationId: event.reservation_id ?? null,
    warehouseCode: event.warehouse_code ?? order?.warehouse_code ?? null,
  };
}

export type ReservationChange = 'none' | 'update' | 'update_and_republish';

/**
 * What to do with an existing shipment when its order is confirmed with
 * `reservationId`. Only a shipment that inventory has not committed yet can
 * move to another reservation; once it has a label, inventory has to be told.
 */
export function planReservationChange(
  shipment: { status: ShipmentStatus; reservationId: string | null; reservationCommittedAt: Date | null },
  reservationId: string | null,
): ReservationChange {
  if (!reservationId || reservationId === shipment.reservationId) return 'none';
  if (shipment.reservationCommittedAt) return 'none';
  if (shipment.status === 'pending') return 'update';
  if (shipment.status === 'label_created') return 'update_and_republish';
  return 'none';
}
