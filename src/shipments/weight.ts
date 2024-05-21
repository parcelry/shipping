import { SkuInfo } from '../clients/inventory';
import { OrderLine } from '../types';

/**
 * Parcel weight for a set of order lines. Lines whose SKU inventory does not
 * know (or knows without a weight) count `fallbackUnitGrams` per unit.
 */
export function parcelWeightGrams(lines: OrderLine[], skus: SkuInfo[], fallbackUnitGrams: number): number {
  const weights = new Map<string, number>();
  for (const s of skus) {
    if (typeof s.weight_grams === 'number' && s.weight_grams > 0) weights.set(s.sku, s.weight_grams);
  }
  let total = 0;
  for (const line of lines) {
    const qty = Number.isFinite(line.quantity) && line.quantity > 0 ? line.quantity : 0;
    total += qty * (weights.get(line.sku) ?? fallbackUnitGrams);
  }
  return Math.round(total);
}
