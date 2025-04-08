export interface SandboxRateRequest {
  from_country: string;
  to_country: string;
  to_postal_code: string;
  weight_grams: number;
  service_level: 'standard' | 'express';
}

export interface SandboxRate {
  carrier: string;
  service: string;
  amount_cents: number;
  currency: string;
  estimated_days: number;
}

type Zone = 'domestic' | 'eu' | 'world';

interface Product {
  carrier: string;
  service: string;
  express: boolean;
  baseCents: Record<Zone, number>;
  perKgCents: number;
  days: Record<Zone, number>;
}

const EU = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
]);

export const PRODUCTS: Product[] = [
  {
    carrier: 'northwind',
    service: 'ground',
    express: false,
    baseCents: { domestic: 495, eu: 895, world: 2150 },
    perKgCents: 85,
    days: { domestic: 2, eu: 4, world: 8 },
  },
  {
    carrier: 'northwind',
    service: 'express',
    express: true,
    baseCents: { domestic: 995, eu: 1695, world: 3900 },
    perKgCents: 140,
    days: { domestic: 1, eu: 2, world: 3 },
  },
  {
    carrier: 'velo',
    service: 'economy',
    express: false,
    baseCents: { domestic: 545, eu: 795, world: 1990 },
    perKgCents: 95,
    days: { domestic: 3, eu: 5, world: 10 },
  },
  {
    carrier: 'velo',
    service: 'priority',
    express: true,
    baseCents: { domestic: 1090, eu: 1590, world: 4200 },
    perKgCents: 120,
    days: { domestic: 1, eu: 1, world: 2 },
  },
];

export function zoneFor(from: string, to: string): Zone {
  const a = from.toUpperCase();
  const b = to.toUpperCase();
  if (a === b) return 'domestic';
  if (EU.has(a) && EU.has(b)) return 'eu';
  return 'world';
}

export function priceFor(product: Product, zone: Zone, weightGrams: number): number {
  // first kilogram is in the base price, every started kilogram after that is billed
  const extraKg = Math.max(0, Math.ceil(weightGrams / 1000) - 1);
  return product.baseCents[zone] + extraKg * product.perKgCents;
}

export function findProduct(carrier: string, service: string): Product | undefined {
  return PRODUCTS.find((p) => p.carrier === carrier && p.service === service);
}

export function quoteRates(req: SandboxRateRequest): SandboxRate[] {
  const zone = zoneFor(req.from_country, req.to_country);
  return PRODUCTS.filter((p) => (req.service_level === 'express' ? p.express : true)).map((p) => ({
    carrier: p.carrier,
    service: p.service,
    amount_cents: priceFor(p, zone, req.weight_grams),
    currency: 'EUR',
    estimated_days: p.days[zone],
  }));
}
