export interface ZplAddress {
  name?: string | null;
  company?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  region?: string | null;
  postal_code?: string | null;
  country?: string | null;
}

export interface ZplLabelOptions {
  carrier: string;
  service: string;
  trackingNumber: string;
  reference?: string | null;
  shipTo: ZplAddress;
  weightGrams: number;
  shipFrom?: string | null;
}

export function renderLabel(opts: ZplLabelOptions): string;
export function isZpl(text: unknown): boolean;
export function sanitize(value: unknown): string;
export function formatWeight(grams: number): string;
