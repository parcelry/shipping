import { CarrierStatus, ShipmentStatus } from '../types';

export interface MachineInput {
  status: ShipmentStatus;
  /** inventory confirmed the stock left the shelf (reservation.committed) */
  reservationCommitted: boolean;
  /** last status the carrier reported, if any */
  carrierStatus: CarrierStatus | null;
}

const CARRIER_PROGRESS: Partial<Record<CarrierStatus, number>> = {
  label_created: 0,
  picked_up: 1,
  in_transit: 2,
  delivered: 3,
};

function carrierProgress(status: CarrierStatus | null): number {
  if (!status) return -1;
  return CARRIER_PROGRESS[status] ?? -1;
}

function next(status: ShipmentStatus, committed: boolean, progress: number): ShipmentStatus | null {
  switch (status) {
    case 'label_created':
      return committed ? 'ready_for_pickup' : null;
    case 'ready_for_pickup':
      return progress >= 1 ? 'shipped' : null;
    case 'shipped':
      return progress >= 2 ? 'in_transit' : null;
    case 'in_transit':
      return progress >= 3 ? 'delivered' : null;
    default:
      return null;
  }
}

/**
 * Statuses a shipment has to step through, in order, given everything we know
 * right now. Both inputs can arrive in either order: a parcel the carrier
 * already scanned still waits in `label_created` until inventory commits, and
 * then walks the whole chain at once.
 */
export function planTransitions(input: MachineInput): ShipmentStatus[] {
  const progress = carrierProgress(input.carrierStatus);
  const steps: ShipmentStatus[] = [];
  let current = input.status;
  for (;;) {
    const to = next(current, input.reservationCommitted, progress);
    if (!to) break;
    steps.push(to);
    current = to;
  }
  return steps;
}

const VOIDABLE: readonly ShipmentStatus[] = ['pending', 'label_created', 'ready_for_pickup', 'exception'];
const TERMINAL: readonly ShipmentStatus[] = ['delivered', 'voided'];

export function canVoid(status: ShipmentStatus): boolean {
  return VOIDABLE.includes(status);
}

export function isTerminal(status: ShipmentStatus): boolean {
  return TERMINAL.includes(status);
}
