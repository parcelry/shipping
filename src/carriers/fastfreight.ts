import { HttpError, requestJson } from '../clients/http';
import {
  CarrierAdapter,
  CarrierError,
  CarrierInfo,
  CarrierTracking,
  LabelRequest,
  PurchasedLabel,
  Rate,
  RateRequest,
} from './types';
import { CarrierStatus } from '../types';

export interface FastFreightOptions {
  url: string;
  apiKey: string;
  accountNumber: string;
  timeoutMs?: number;
}

interface FfQuote {
  product: string;
  price: { amount: string; currency: string };
  transitDays: number;
}

interface FfConsignment {
  consignmentId: string;
  barcode: string;
  trackUrl?: string;
  price: { amount: string; currency: string };
}

const PRODUCTS: Record<string, { name: string; serviceLevel: 'standard' | 'express' }> = {
  FF_ROAD: { name: 'FastFreight Road', serviceLevel: 'standard' },
  FF_AIR: { name: 'FastFreight Air', serviceLevel: 'express' },
};

// FastFreight milestone codes -> our carrier status
const MILESTONES: Record<string, CarrierStatus> = {
  BOOKED: 'label_created',
  COLLECTED: 'picked_up',
  DEPOT: 'in_transit',
  LINEHAUL: 'in_transit',
  OUT_FOR_DELIVERY: 'in_transit',
  POD: 'delivered',
  CANCELLED: 'voided',
  HELD: 'exception',
};

export function decimalToCents(amount: string): number {
  const value = Number(amount);
  if (!Number.isFinite(value)) throw new CarrierError(`fastfreight returned a bad amount "${amount}"`, 'bad_carrier_response');
  return Math.round(value * 100);
}

export function mapMilestone(code: string): CarrierStatus {
  return MILESTONES[code.toUpperCase()] ?? 'unknown';
}

/**
 * FastFreight (pallet + parcel road network). Only wired up when
 * FASTFREIGHT_ENABLED is set.
 *
 * TODO(SHIP-188): labels come back as PDF only, we need their ZPL endpoint
 * before this can go live for the warehouse printers.
 */
export class FastFreightAdapter implements CarrierAdapter {
  readonly name = 'fastfreight';

  constructor(private readonly opts: FastFreightOptions) {}

  carriers(): CarrierInfo[] {
    return [
      {
        code: 'fastfreight',
        name: 'FastFreight',
        services: Object.entries(PRODUCTS).map(([code, p]) => ({ code, name: p.name, serviceLevel: p.serviceLevel })),
      },
    ];
  }

  async getRates(req: RateRequest): Promise<Rate[]> {
    const body = await this.call<{ quotes: FfQuote[] }>('POST', '/quotes', {
      account: this.opts.accountNumber,
      origin: { countryCode: req.fromCountry },
      destination: { countryCode: req.toCountry, postcode: req.toPostalCode },
      // FastFreight wants kilograms with one decimal
      weightKg: Math.max(0.1, Math.ceil(req.weightGrams / 100) / 10),
    });
    return (body.quotes ?? [])
      .filter((q) => PRODUCTS[q.product] !== undefined)
      .map((q) => ({
        adapter: this.name,
        carrier: 'fastfreight',
        service: q.product,
        amountCents: decimalToCents(q.price.amount),
        currency: q.price.currency,
        estimatedDays: q.transitDays,
      }));
  }

  async purchaseLabel(req: LabelRequest): Promise<PurchasedLabel> {
    const body = await this.call<FfConsignment>('POST', '/consignments', {
      account: this.opts.accountNumber,
      product: req.service,
      customerReference: req.reference,
      consignee: {
        name: req.shipTo.name,
        company: req.shipTo.company ?? undefined,
        street1: req.shipTo.line1,
        street2: req.shipTo.line2 ?? undefined,
        city: req.shipTo.city,
        state: req.shipTo.region,
        postcode: req.shipTo.postal_code,
        countryCode: req.shipTo.country,
        phone: req.shipTo.phone ?? undefined,
      },
      weightKg: Math.max(0.1, Math.ceil(req.weightGrams / 100) / 10),
    });
    return {
      labelId: body.consignmentId,
      trackingNumber: body.barcode,
      trackingUrl: body.trackUrl ?? null,
      labelZpl: null,
      amountCents: decimalToCents(body.price.amount),
      currency: body.price.currency,
    };
  }

  async getTracking(trackingNumber: string): Promise<CarrierTracking> {
    const body = await this.call<{
      barcode: string;
      milestones: Array<{ code: string; text?: string; depot?: string; at: string }>;
    }>('GET', `/track/${encodeURIComponent(trackingNumber)}`);
    const events = (body.milestones ?? []).map((m) => ({
      status: mapMilestone(m.code),
      description: m.text ?? m.code,
      location: m.depot ?? null,
      occurredAt: new Date(m.at),
    }));
    const last = events[events.length - 1];
    return {
      trackingNumber: body.barcode,
      status: last ? (last.status as CarrierStatus) : 'unknown',
      events,
    };
  }

  async voidLabel(labelId: string): Promise<void> {
    await this.call('POST', `/consignments/${encodeURIComponent(labelId)}/cancel`, {});
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    try {
      const res = await requestJson<T>(`${this.opts.url}${path}`, {
        method,
        body,
        headers: { authorization: `ApiKey ${this.opts.apiKey}` },
        timeoutMs: this.opts.timeoutMs,
      });
      return res.body;
    } catch (err) {
      if (err instanceof HttpError) {
        throw new CarrierError(`fastfreight ${method} ${path} failed: HTTP ${err.status}`, `http_${err.status}`, err.status >= 500);
      }
      throw new CarrierError(`fastfreight ${method} ${path} failed: ${(err as Error).message}`, 'carrier_unreachable');
    }
  }
}
