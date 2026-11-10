import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import { Address, Shipment } from '../../src/types';

export const JWT_SECRET = 'test-jwt-secret';
export const SERVICE_AUTH_SECRET = 'test-service-secret';

export const CUSTOMER_A = '0b0e6a4e-5a53-4a0e-9a53-0d6f7a1c1a01';
export const CUSTOMER_B = '0b0e6a4e-5a53-4a0e-9a53-0d6f7a1c1a02';

export function address(overrides: Partial<Address> = {}): Address {
  return {
    name: 'Jo Bloggs',
    company: null,
    line1: 'Keizersgracht 1',
    line2: null,
    city: 'Amsterdam',
    region: 'NH',
    postal_code: '1015 CJ',
    country: 'NL',
    phone: null,
    email: 'jo@customer.example',
    ...overrides,
  };
}

export function shipment(overrides: Partial<Shipment> = {}): Shipment {
  const now = new Date('2026-03-02T09:00:00Z');
  return {
    id: randomUUID(),
    orderId: randomUUID(),
    orderNumber: 'PO-000123',
    customerId: CUSTOMER_A,
    reservationId: randomUUID(),
    warehouseCode: 'AMS1',
    status: 'label_created',
    serviceLevel: 'standard',
    preferredCarrier: null,
    carrier: 'northwind',
    service: 'ground',
    trackingNumber: 'NW0SQ3K7P9F3A1CK',
    trackingUrl: 'http://carrier-sandbox:3900/track/NW0SQ3K7P9F3A1CK',
    carrierLabelId: 'lbl_NW0SQ3K7P9F3A1CK',
    costCents: 495,
    currency: 'EUR',
    weightGrams: 1200,
    shipTo: address(),
    lines: [{ sku: 'MUG-01', quantity: 2 }],
    labelAttempts: 0,
    lastError: null,
    nextAttemptAt: null,
    reservationCommittedAt: null,
    carrierStatus: 'label_created',
    correlationId: null,
    createdAt: now,
    updatedAt: now,
    shippedAt: null,
    deliveredAt: null,
    voidedAt: null,
    ...overrides,
  };
}

export function userToken(claims: Record<string, unknown> = {}, secret = JWT_SECRET, expiresInSeconds = 3600): string {
  return jwt.sign(
    { sub: randomUUID(), email: 'user@merchant.example', customer_id: CUSTOMER_A, role: 'merchant_admin', iss: 'parcelry-core', ...claims },
    secret,
    { algorithm: 'HS256', expiresIn: expiresInSeconds },
  );
}

export function staffToken(): string {
  return userToken({ role: 'staff', customer_id: null, email: 'ops@parcelry.example' });
}

export function serviceToken(claims: Record<string, unknown> = {}, secret = SERVICE_AUTH_SECRET): string {
  return jwt.sign({ iss: 'core-api', aud: 'shipping', scope: 'internal', ...claims }, secret, {
    algorithm: 'HS256',
    expiresIn: 120,
  });
}
