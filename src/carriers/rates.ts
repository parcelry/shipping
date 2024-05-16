import { ServiceLevel } from '../types';
import { Rate } from './types';

/** An express shipment has to be at the door within this many days. */
export const EXPRESS_MAX_DAYS = 2;

export interface RateCriteria {
  serviceLevel: ServiceLevel;
}

export function satisfiesServiceLevel(rate: Rate, serviceLevel: ServiceLevel): boolean {
  if (serviceLevel === 'express') return rate.estimatedDays <= EXPRESS_MAX_DAYS;
  return true;
}

function compare(a: Rate, b: Rate): number {
  return (
    a.amountCents - b.amountCents ||
    a.estimatedDays - b.estimatedDays ||
    a.carrier.localeCompare(b.carrier) ||
    a.service.localeCompare(b.service)
  );
}

/** Cheapest rate that meets the service level. */
export function selectRate(rates: Rate[], criteria: RateCriteria): Rate | null {
  const eligible = rates.filter(
    (r) => Number.isFinite(r.amountCents) && r.amountCents >= 0 && satisfiesServiceLevel(r, criteria.serviceLevel),
  );
  if (eligible.length === 0) return null;
  return [...eligible].sort(compare)[0];
}
