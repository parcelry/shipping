import { describe, expect, it } from 'vitest';
import { parcelWeightGrams } from '../../src/shipments/weight';

describe('parcelWeightGrams', () => {
  const lines = [
    { sku: 'MUG-01', quantity: 2 },
    { sku: 'TEE-M', quantity: 3 },
  ];

  it('sums sku weights times quantity', () => {
    const skus = [
      { sku: 'MUG-01', weight_grams: 350 },
      { sku: 'TEE-M', weight_grams: 180 },
    ];
    expect(parcelWeightGrams(lines, skus, 500)).toBe(2 * 350 + 3 * 180);
  });

  it('uses the fallback for unknown skus', () => {
    expect(parcelWeightGrams(lines, [{ sku: 'MUG-01', weight_grams: 350 }], 500)).toBe(2 * 350 + 3 * 500);
  });

  it('uses the fallback for everything when inventory returned nothing', () => {
    expect(parcelWeightGrams(lines, [], 500)).toBe(2500);
  });

  it('treats a missing or zero weight as unknown', () => {
    const skus = [
      { sku: 'MUG-01', weight_grams: 0 },
      { sku: 'TEE-M', weight_grams: null },
    ];
    expect(parcelWeightGrams(lines, skus, 500)).toBe(2500);
  });

  it('ignores nonsense quantities', () => {
    expect(parcelWeightGrams([{ sku: 'A', quantity: -1 }, { sku: 'B', quantity: Number.NaN }], [], 500)).toBe(0);
  });
});
