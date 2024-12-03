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
  normaliseCarrierStatus,
} from './types';

interface SandboxRate {
  carrier: string;
  service: string;
  amount_cents: number;
  currency: string;
  estimated_days: number;
}

interface SandboxLabel {
  label_id: string;
  tracking_number: string;
  tracking_url?: string | null;
  label_zpl?: string | null;
  amount_cents: number;
  currency: string;
}

interface SandboxTracking {
  tracking_number: string;
  status: string;
  events?: Array<{ status: string; description?: string; location?: string | null; occurred_at: string }>;
}

export interface SandboxAdapterOptions {
  url: string;
  apiKey: string;
  timeoutMs?: number;
}

/** Talks to carrier-sandbox, which fronts the `northwind` and `velo` carriers. */
export class SandboxCarrierAdapter implements CarrierAdapter {
  readonly name = 'sandbox';

  constructor(private readonly opts: SandboxAdapterOptions) {}

  carriers(): CarrierInfo[] {
    return [
      {
        code: 'northwind',
        name: 'Northwind Parcel',
        services: [
          { code: 'ground', name: 'Northwind Ground', serviceLevel: 'standard' },
          { code: 'express', name: 'Northwind Express', serviceLevel: 'express' },
        ],
      },
      {
        code: 'velo',
        name: 'Velo Logistics',
        services: [
          { code: 'economy', name: 'Velo Economy', serviceLevel: 'standard' },
          { code: 'priority', name: 'Velo Priority', serviceLevel: 'express' },
        ],
      },
    ];
  }

  async getRates(req: RateRequest): Promise<Rate[]> {
    const body = await this.call<{ rates?: SandboxRate[] }>('POST', '/rates', {
      from_country: req.fromCountry,
      to_country: req.toCountry,
      to_postal_code: req.toPostalCode,
      weight_grams: req.weightGrams,
      service_level: req.serviceLevel,
    });
    return (body?.rates ?? []).map((r) => ({
      adapter: this.name,
      carrier: r.carrier,
      service: r.service,
      amountCents: r.amount_cents,
      currency: r.currency,
      estimatedDays: r.estimated_days,
    }));
  }

  async purchaseLabel(req: LabelRequest): Promise<PurchasedLabel> {
    const body = await this.call<SandboxLabel>('POST', '/labels', {
      carrier: req.carrier,
      service: req.service,
      reference: req.reference,
      ship_to: req.shipTo,
      weight_grams: req.weightGrams,
      from_country: req.fromCountry,
    });
    if (!body?.label_id || !body.tracking_number) {
      throw new CarrierError('carrier returned a label without id or tracking number', 'bad_carrier_response');
    }
    return {
      labelId: body.label_id,
      trackingNumber: body.tracking_number,
      trackingUrl: body.tracking_url ?? null,
      labelZpl: body.label_zpl ?? null,
      amountCents: body.amount_cents,
      currency: body.currency,
    };
  }

  async getTracking(trackingNumber: string): Promise<CarrierTracking> {
    const body = await this.call<SandboxTracking>('GET', `/tracking/${encodeURIComponent(trackingNumber)}`);
    return {
      trackingNumber: body.tracking_number,
      status: normaliseCarrierStatus(body.status),
      events: (body.events ?? []).map((e) => ({
        status: e.status,
        description: e.description ?? '',
        location: e.location ?? null,
        occurredAt: new Date(e.occurred_at),
      })),
    };
  }

  async voidLabel(labelId: string): Promise<void> {
    try {
      await this.call('DELETE', `/labels/${encodeURIComponent(labelId)}`);
    } catch (err) {
      // already gone at the carrier is as good as voided
      if (err instanceof CarrierError && err.code === 'not_found') return;
      throw err;
    }
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    try {
      const res = await requestJson<T>(`${this.opts.url}${path}`, {
        method,
        body,
        headers: { 'x-carrier-key': this.opts.apiKey },
        timeoutMs: this.opts.timeoutMs,
      });
      return res.body;
    } catch (err) {
      if (err instanceof HttpError) {
        const detail = (err.body as { error?: { code?: string; message?: string } } | null)?.error;
        const code = detail?.code ?? (err.status === 404 ? 'not_found' : `http_${err.status}`);
        const retryable = err.status >= 500 || err.status === 429;
        throw new CarrierError(`sandbox ${method} ${path} failed: ${detail?.message ?? `HTTP ${err.status}`}`, code, retryable);
      }
      throw new CarrierError(`sandbox ${method} ${path} failed: ${(err as Error).message}`, 'carrier_unreachable');
    }
  }
}
