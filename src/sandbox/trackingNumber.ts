import { randomBytes } from 'crypto';

/*
 * Tracking numbers carry everything needed to answer a tracking query
 * without any stored state:
 *
 *   NW  0SQ3K7P  9F3A1C  K
 *   |   |        |       check character
 *   |   |        random suffix (6 hex)
 *   |   purchase time, epoch seconds in base36, 7 chars
 *   carrier prefix
 */

const PREFIXES: Record<string, string> = {
  northwind: 'NW',
  velo: 'VL',
};

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const EPOCH_LEN = 7;
const SUFFIX_LEN = 6;

export interface DecodedTrackingNumber {
  carrier: string;
  purchasedAt: Date;
}

function checkChar(body: string): string {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    sum = (sum * 31 + ALPHABET.indexOf(body[i]) + 1) % 1_000_003;
  }
  return ALPHABET[sum % ALPHABET.length];
}

export function encodeTrackingNumber(carrier: string, purchasedAt: Date, suffix?: string): string {
  const prefix = PREFIXES[carrier];
  if (!prefix) throw new Error(`unknown carrier ${carrier}`);
  const epoch = Math.floor(purchasedAt.getTime() / 1000)
    .toString(36)
    .toUpperCase()
    .padStart(EPOCH_LEN, '0');
  const rand = (suffix ?? randomBytes(SUFFIX_LEN / 2).toString('hex')).toUpperCase();
  const body = `${prefix}${epoch}${rand}`;
  return body + checkChar(body);
}

export function decodeTrackingNumber(trackingNumber: string): DecodedTrackingNumber | null {
  const value = trackingNumber.trim().toUpperCase();
  if (value.length !== 2 + EPOCH_LEN + SUFFIX_LEN + 1) return null;
  if (!/^[0-9A-Z]+$/.test(value)) return null;
  const body = value.slice(0, -1);
  if (checkChar(body) !== value.slice(-1)) return null;
  const carrier = Object.keys(PREFIXES).find((c) => PREFIXES[c] === value.slice(0, 2));
  if (!carrier) return null;
  const epoch = parseInt(value.slice(2, 2 + EPOCH_LEN), 36);
  if (!Number.isFinite(epoch)) return null;
  return { carrier, purchasedAt: new Date(epoch * 1000) };
}

const LABEL_PREFIX = 'lbl_';

export function labelIdFor(trackingNumber: string): string {
  return LABEL_PREFIX + trackingNumber;
}

export function trackingNumberForLabel(labelId: string): string | null {
  if (!labelId.startsWith(LABEL_PREFIX)) return null;
  return labelId.slice(LABEL_PREFIX.length);
}
