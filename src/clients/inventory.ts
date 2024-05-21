import { mintServiceToken } from '../auth/tokens';
import { requestJson } from './http';

export interface SkuInfo {
  sku: string;
  name?: string;
  weight_grams?: number | null;
  length_mm?: number | null;
  width_mm?: number | null;
  height_mm?: number | null;
}

export interface SkuSource {
  getSkus(customerId: string, skus: string[]): Promise<SkuInfo[]>;
}

export class InventoryClient implements SkuSource {
  constructor(
    private readonly baseUrl: string,
    private readonly serviceAuthSecret: string,
    private readonly timeoutMs: number,
  ) {}

  async getSkus(customerId: string, skus: string[]): Promise<SkuInfo[]> {
    if (skus.length === 0) return [];
    const query = new URLSearchParams({ customer_id: customerId, sku: skus.join(',') });
    const res = await requestJson<{ items?: SkuInfo[] }>(`${this.baseUrl}/internal/skus?${query.toString()}`, {
      headers: { authorization: `Bearer ${mintServiceToken(this.serviceAuthSecret, 'inventory')}` },
      timeoutMs: this.timeoutMs,
    });
    return Array.isArray(res.body?.items) ? res.body.items : [];
  }
}
