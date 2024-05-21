import { mintServiceToken } from '../auth/tokens';
import { Address, OrderLine } from '../types';
import { HttpError, requestJson } from './http';

/** Subset of core-api's internal Order representation that shipping reads. */
export interface CoreOrder {
  id: string;
  order_number?: string | null;
  customer_id?: string | null;
  status?: string | null;
  lines?: OrderLine[] | null;
  ship_to?: Address | null;
  service_level?: string | null;
  reservation_id?: string | null;
  warehouse_code?: string | null;
  customer?: {
    id?: string;
    name?: string;
    shipping_prefs?: {
      preferred_carrier?: string | null;
      default_service_level?: string | null;
    } | null;
  } | null;
}

export interface OrderSource {
  /** null when core-api does not know the order */
  getOrder(orderId: string): Promise<CoreOrder | null>;
}

export class CoreApiClient implements OrderSource {
  constructor(
    private readonly baseUrl: string,
    private readonly serviceAuthSecret: string,
    private readonly timeoutMs: number,
  ) {}

  async getOrder(orderId: string): Promise<CoreOrder | null> {
    try {
      const res = await requestJson<CoreOrder>(`${this.baseUrl}/internal/orders/${encodeURIComponent(orderId)}`, {
        headers: { authorization: `Bearer ${mintServiceToken(this.serviceAuthSecret, 'core-api')}` },
        timeoutMs: this.timeoutMs,
      });
      return res.body;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return null;
      throw err;
    }
  }
}
