import { ApiError } from './errors';

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

function parse(raw: unknown, name: string, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new ApiError(400, 'invalid_parameter', `${name} must be a non-negative integer`);
  return n;
}

export function parsePagination(query: { limit?: unknown; offset?: unknown }): { limit: number; offset: number } {
  const limit = parse(query.limit, 'limit', DEFAULT_LIMIT);
  return {
    limit: Math.min(Math.max(limit, 1), MAX_LIMIT),
    offset: parse(query.offset, 'offset', 0),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}
