import { Address, Shipment, TrackingEvent } from '../types';

/*
 * The public JSON API of this service is camelCase. It predates the
 * platform-wide snake_case convention and existing API clients depend on it.
 */

export interface AddressDto {
  name: string;
  company: string | null;
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  phone: string | null;
  email: string | null;
}

export interface ShipmentDto {
  id: string;
  orderId: string;
  orderNumber: string | null;
  customerId: string;
  status: string;
  carrier: string | null;
  service: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  costCents: number | null;
  currency: string | null;
  weightGrams: number;
  warehouseCode: string | null;
  shipTo: AddressDto;
  createdAt: string;
  shippedAt: string | null;
  deliveredAt: string | null;
}

export interface TrackingEventDto {
  status: string;
  description: string;
  location: string | null;
  occurredAt: string;
}

const iso = (d: Date | null): string | null => (d ? new Date(d).toISOString() : null);

export function toAddressDto(a: Address): AddressDto {
  return {
    name: a.name,
    company: a.company ?? null,
    line1: a.line1,
    line2: a.line2 ?? null,
    city: a.city,
    region: a.region,
    postalCode: a.postal_code,
    country: a.country,
    phone: a.phone ?? null,
    email: a.email ?? null,
  };
}

export function toShipmentDto(s: Shipment): ShipmentDto {
  return {
    id: s.id,
    orderId: s.orderId,
    orderNumber: s.orderNumber,
    customerId: s.customerId,
    status: s.status,
    carrier: s.carrier,
    service: s.service,
    trackingNumber: s.trackingNumber,
    trackingUrl: s.trackingUrl,
    costCents: s.costCents,
    currency: s.currency,
    weightGrams: s.weightGrams,
    warehouseCode: s.warehouseCode,
    shipTo: toAddressDto(s.shipTo),
    createdAt: new Date(s.createdAt).toISOString(),
    shippedAt: iso(s.shippedAt),
    deliveredAt: iso(s.deliveredAt),
  };
}

export function toTrackingEventDto(e: TrackingEvent): TrackingEventDto {
  return {
    status: e.status,
    description: e.description,
    location: e.location,
    occurredAt: new Date(e.occurredAt).toISOString(),
  };
}
