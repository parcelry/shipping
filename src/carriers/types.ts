import { Address, CarrierStatus, ServiceLevel } from '../types';

export interface RateRequest {
  fromCountry: string;
  toCountry: string;
  toPostalCode: string;
  weightGrams: number;
  serviceLevel: ServiceLevel;
}

export interface Rate {
  /** adapter that produced the rate; one adapter may front several carriers */
  adapter: string;
  carrier: string;
  service: string;
  amountCents: number;
  currency: string;
  estimatedDays: number;
}

export interface LabelRequest {
  carrier: string;
  service: string;
  reference: string;
  shipTo: Address;
  weightGrams: number;
  /** origin country, lets the carrier price the label like the quoted rate */
  fromCountry?: string;
}

export interface PurchasedLabel {
  labelId: string;
  trackingNumber: string;
  trackingUrl: string | null;
  /** null when the carrier only hands out PDF labels */
  labelZpl: string | null;
  amountCents: number;
  currency: string;
}

export interface CarrierTrackingEvent {
  status: string;
  description: string;
  location: string | null;
  occurredAt: Date;
}

export interface CarrierTracking {
  trackingNumber: string;
  status: CarrierStatus;
  events: CarrierTrackingEvent[];
}

export interface CarrierService {
  code: string;
  name: string;
  serviceLevel: ServiceLevel;
}

export interface CarrierInfo {
  code: string;
  name: string;
  services: CarrierService[];
}

export interface CarrierAdapter {
  readonly name: string;
  carriers(): CarrierInfo[];
  getRates(req: RateRequest): Promise<Rate[]>;
  purchaseLabel(req: LabelRequest): Promise<PurchasedLabel>;
  getTracking(trackingNumber: string): Promise<CarrierTracking>;
  /** Resolves when the label is void at the carrier (also when it already was). */
  voidLabel(labelId: string): Promise<void>;
}

export class CarrierError extends Error {
  constructor(
    message: string,
    public readonly code: string = 'carrier_error',
    public readonly retryable: boolean = true,
  ) {
    super(message);
    this.name = 'CarrierError';
  }
}

const KNOWN: readonly string[] = ['label_created', 'picked_up', 'in_transit', 'delivered', 'voided', 'exception'];

export function normaliseCarrierStatus(value: unknown): CarrierStatus {
  if (typeof value !== 'string') return 'unknown';
  const v = value.toLowerCase();
  return KNOWN.includes(v) ? (v as CarrierStatus) : 'unknown';
}
