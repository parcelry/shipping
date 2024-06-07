import { describe, expect, it } from 'vitest';
import { canVoid, isTerminal, planTransitions } from '../../src/shipments/stateMachine';
import { SHIPMENT_STATUSES } from '../../src/types';

describe('planTransitions', () => {
  it('waits in label_created until the reservation is committed', () => {
    expect(planTransitions({ status: 'label_created', reservationCommitted: false, carrierStatus: 'label_created' })).toEqual([]);
    expect(planTransitions({ status: 'label_created', reservationCommitted: true, carrierStatus: 'label_created' })).toEqual([
      'ready_for_pickup',
    ]);
  });

  it('ships once the carrier has the parcel', () => {
    expect(planTransitions({ status: 'ready_for_pickup', reservationCommitted: true, carrierStatus: 'picked_up' })).toEqual(['shipped']);
    expect(planTransitions({ status: 'ready_for_pickup', reservationCommitted: true, carrierStatus: 'label_created' })).toEqual([]);
  });

  it('holds a carrier scan that arrives before the commit', () => {
    expect(planTransitions({ status: 'label_created', reservationCommitted: false, carrierStatus: 'picked_up' })).toEqual([]);
    expect(planTransitions({ status: 'label_created', reservationCommitted: false, carrierStatus: 'delivered' })).toEqual([]);
  });

  it('catches up in one go when the commit arrives after the pickup', () => {
    expect(planTransitions({ status: 'label_created', reservationCommitted: true, carrierStatus: 'picked_up' })).toEqual([
      'ready_for_pickup',
      'shipped',
    ]);
  });

  it('never skips shipped on the way to delivered', () => {
    expect(planTransitions({ status: 'label_created', reservationCommitted: true, carrierStatus: 'delivered' })).toEqual([
      'ready_for_pickup',
      'shipped',
      'in_transit',
      'delivered',
    ]);
    expect(planTransitions({ status: 'ready_for_pickup', reservationCommitted: true, carrierStatus: 'in_transit' })).toEqual([
      'shipped',
      'in_transit',
    ]);
  });

  it('follows the carrier after shipping', () => {
    expect(planTransitions({ status: 'shipped', reservationCommitted: true, carrierStatus: 'picked_up' })).toEqual([]);
    expect(planTransitions({ status: 'shipped', reservationCommitted: true, carrierStatus: 'in_transit' })).toEqual(['in_transit']);
    expect(planTransitions({ status: 'in_transit', reservationCommitted: true, carrierStatus: 'delivered' })).toEqual(['delivered']);
  });

  it('never moves backwards', () => {
    expect(planTransitions({ status: 'in_transit', reservationCommitted: true, carrierStatus: 'picked_up' })).toEqual([]);
    expect(planTransitions({ status: 'delivered', reservationCommitted: true, carrierStatus: 'label_created' })).toEqual([]);
  });

  it('does nothing for pending, voided and exception shipments', () => {
    for (const status of ['pending', 'voided', 'exception'] as const) {
      expect(planTransitions({ status, reservationCommitted: true, carrierStatus: 'delivered' })).toEqual([]);
    }
  });

  it('ignores carrier statuses it cannot place', () => {
    expect(planTransitions({ status: 'ready_for_pickup', reservationCommitted: true, carrierStatus: 'exception' })).toEqual([]);
    expect(planTransitions({ status: 'ready_for_pickup', reservationCommitted: true, carrierStatus: 'unknown' })).toEqual([]);
    expect(planTransitions({ status: 'ready_for_pickup', reservationCommitted: true, carrierStatus: null })).toEqual([]);
  });
});

describe('canVoid / isTerminal', () => {
  it('allows voiding only before the carrier has the parcel', () => {
    const voidable = SHIPMENT_STATUSES.filter(canVoid);
    expect(voidable).toEqual(['pending', 'label_created', 'ready_for_pickup', 'exception']);
  });

  it('knows terminal statuses', () => {
    expect(SHIPMENT_STATUSES.filter(isTerminal)).toEqual(['delivered', 'voided']);
  });
});
