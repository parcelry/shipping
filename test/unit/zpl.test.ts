import { describe, expect, it } from 'vitest';
import { formatWeight, isZpl, renderLabel, sanitize } from '../../src/legacy/zpl';
import { address } from '../helpers/fixtures';

describe('renderLabel', () => {
  const label = renderLabel({
    carrier: 'northwind',
    service: 'ground',
    trackingNumber: 'NW0SQ3K7P9F3A1CK',
    reference: 'PO-000123',
    shipTo: address({ company: 'Bloggs & Co' }),
    weightGrams: 1250,
    shipFrom: 'AMS1',
  });

  it('produces a complete ZPL document', () => {
    expect(isZpl(label)).toBe(true);
    expect(label.startsWith('^XA\n')).toBe(true);
    expect(label.trimEnd().endsWith('^XZ')).toBe(true);
  });

  it('contains carrier, address, reference, weight and barcode', () => {
    expect(label).toContain('^FDNORTHWIND^FS');
    expect(label).toContain('^FDJo Bloggs^FS');
    expect(label).toContain('^FDBloggs & Co^FS');
    expect(label).toContain('^FD1015 CJ Amsterdam, NH^FS');
    expect(label).toContain('REF: PO-000123');
    expect(label).toContain('WEIGHT: 1.25 kg');
    expect(label).toContain('FROM: AMS1');
    expect(label).toMatch(/\^BCN,200,Y,N,N\^FDNW0SQ3K7P9F3A1CK\^FS/);
  });

  it('survives a sparse address', () => {
    const sparse = renderLabel({ carrier: 'velo', service: 'economy', trackingNumber: 'VL1', shipTo: {}, weightGrams: 0 });
    expect(isZpl(sparse)).toBe(true);
    expect(sparse).toContain('REF: -');
  });
});

describe('sanitize', () => {
  it('strips ZPL control characters and line breaks', () => {
    expect(sanitize('a^b~c\\d')).toBe('a b c d');
    expect(sanitize('line1\nline2')).toBe('line1 line2');
  });
  it('replaces non-ASCII', () => {
    expect(sanitize('Zürich')).toBe('Z?rich');
  });
  it('handles null and numbers', () => {
    expect(sanitize(null)).toBe('');
    expect(sanitize(42)).toBe('42');
  });
});

describe('formatWeight / isZpl', () => {
  it('formats grams and kilograms', () => {
    expect(formatWeight(750)).toBe('750 g');
    expect(formatWeight(1000)).toBe('1.00 kg');
    expect(formatWeight(12345)).toBe('12.35 kg');
  });
  it('recognises ZPL', () => {
    expect(isZpl('^XA^FDx^FS^XZ')).toBe(true);
    expect(isZpl('%PDF-1.4')).toBe(false);
    expect(isZpl(null)).toBe(false);
  });
});
