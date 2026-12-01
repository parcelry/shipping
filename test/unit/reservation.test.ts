import { describe, expect, it } from 'vitest';
import { planReservationChange, resolveReservation } from '../../src/shipments/reservation';

describe('resolveReservation', () => {
  const event = { reservation_id: 'res-event', warehouse_code: 'AMS1' };

  it("takes core-api's reservation and warehouse over the event's", () => {
    expect(resolveReservation({ reservation_id: 'res-core', warehouse_code: 'RTM1' }, event)).toEqual({
      reservationId: 'res-core',
      warehouseCode: 'RTM1',
    });
  });

  it('uses the event when core-api did not answer', () => {
    expect(resolveReservation(null, event)).toEqual({ reservationId: 'res-event', warehouseCode: 'AMS1' });
  });

  it('uses the event when the order has no reservation', () => {
    expect(resolveReservation({ reservation_id: null, warehouse_code: null }, event)).toEqual({
      reservationId: 'res-event',
      warehouseCode: 'AMS1',
    });
  });

  it('is empty when neither source has a reservation', () => {
    expect(resolveReservation(null, {})).toEqual({ reservationId: null, warehouseCode: null });
  });
});

describe('planReservationChange', () => {
  const shipment = { status: 'label_created' as const, reservationId: 'res-1', reservationCommittedAt: null };

  it('does nothing when the reservation is unchanged or unknown', () => {
    expect(planReservationChange(shipment, 'res-1')).toBe('none');
    expect(planReservationChange(shipment, null)).toBe('none');
  });

  it('announces a labelled shipment again', () => {
    expect(planReservationChange(shipment, 'res-2')).toBe('update_and_republish');
  });

  it('only updates a shipment that has no label yet', () => {
    expect(planReservationChange({ ...shipment, status: 'pending' }, 'res-2')).toBe('update');
  });

  it('leaves committed and finished shipments alone', () => {
    for (const status of ['ready_for_pickup', 'shipped', 'in_transit', 'delivered', 'voided', 'exception'] as const) {
      expect(planReservationChange({ ...shipment, status }, 'res-2')).toBe('none');
    }
    expect(planReservationChange({ ...shipment, status: 'pending', reservationCommittedAt: new Date() }, 'res-2')).toBe('none');
  });
});
