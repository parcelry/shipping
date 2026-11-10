export const SHIPMENT_STATUSES = [
  'pending',
  'label_created',
  'ready_for_pickup',
  'shipped',
  'in_transit',
  'delivered',
  'voided',
  'exception',
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const SERVICE_LEVELS = ['standard', 'express'] as const;
export type ServiceLevel = (typeof SERVICE_LEVELS)[number];

export function isShipmentStatus(value: unknown): value is ShipmentStatus {
  return typeof value === 'string' && (SHIPMENT_STATUSES as readonly string[]).includes(value);
}

export function isServiceLevel(value: unknown): value is ServiceLevel {
  return typeof value === 'string' && (SERVICE_LEVELS as readonly string[]).includes(value);
}

/** Address as it travels on events and between services (snake_case). */
export interface Address {
  name: string;
  company: string | null;
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postal_code: string;
  country: string;
  phone: string | null;
  email: string | null;
}

export interface OrderLine {
  sku: string;
  quantity: number;
  unit_price_cents?: number;
}

/** What a carrier says about a parcel, normalised across adapters. */
export type CarrierStatus = 'label_created' | 'picked_up' | 'in_transit' | 'delivered' | 'voided' | 'exception' | 'unknown';

export interface Shipment {
  id: string;
  orderId: string;
  orderNumber: string | null;
  customerId: string;
  reservationId: string | null;
  warehouseCode: string | null;
  status: ShipmentStatus;
  serviceLevel: ServiceLevel;
  preferredCarrier: string | null;
  carrier: string | null;
  service: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  carrierLabelId: string | null;
  costCents: number | null;
  currency: string | null;
  weightGrams: number;
  shipTo: Address;
  lines: OrderLine[];
  labelAttempts: number;
  lastError: string | null;
  nextAttemptAt: Date | null;
  reservationCommittedAt: Date | null;
  carrierStatus: CarrierStatus | null;
  correlationId: string | null;
  createdAt: Date;
  updatedAt: Date;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  voidedAt: Date | null;
}

export interface TrackingEvent {
  status: string;
  description: string;
  location: string | null;
  occurredAt: Date;
}

export interface Label {
  shipmentId: string;
  format: string;
  content: string;
  createdAt: Date;
}
