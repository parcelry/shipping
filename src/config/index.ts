export interface AppConfig {
  serviceName: 'shipping';
  logLevel: string;
  port: number;
  workerHealthPort: number;
  databaseUrl: string;
  amqpUrl: string;
  jwtSecret: string;
  serviceAuthSecret: string;
  coreApiUrl: string;
  inventoryUrl: string;
  httpTimeoutMs: number;
  carriers: {
    sandbox: { url: string; apiKey: string };
    fastfreight: { enabled: boolean; url: string; apiKey: string; accountNumber: string };
  };
  trackingPollSeconds: number;
  labelRetrySeconds: number;
  labelMaxAttempts: number;
  outboxPollMs: number;
  defaultOriginCountry: string;
  fallbackUnitWeightGrams: number;
}

export interface SandboxConfig {
  logLevel: string;
  port: number;
  apiKey: string;
  pickupSeconds: number;
  transitSeconds: number;
  deliverySeconds: number;
  labelFailureRate: number;
  trackingUrlBase: string;
}

type Env = Record<string, string | undefined>;

function str(env: Env, key: string, fallback?: string): string {
  const value = env[key];
  if (value !== undefined && value !== '') return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required environment variable ${key}`);
}

function int(env: Env, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`environment variable ${key} must be a non-negative number, got "${raw}"`);
  }
  return value;
}

function bool(env: Env, key: string, fallback: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export function loadConfig(env: Env = process.env): AppConfig {
  // CARRIER_API_URL is the pre-1.9 name, some environments still set it.
  const sandboxUrl = env.CARRIER_SANDBOX_URL || env.CARRIER_API_URL || 'http://carrier-sandbox:3900';

  return {
    serviceName: 'shipping',
    logLevel: str(env, 'LOG_LEVEL', 'info'),
    port: int(env, 'PORT', 3000),
    workerHealthPort: int(env, 'WORKER_HEALTH_PORT', 3001),
    databaseUrl: str(env, 'DATABASE_URL'),
    amqpUrl: str(env, 'AMQP_URL', 'amqp://guest:guest@localhost:5672/'),
    jwtSecret: str(env, 'JWT_SECRET'),
    serviceAuthSecret: str(env, 'SERVICE_AUTH_SECRET'),
    coreApiUrl: trimSlash(str(env, 'CORE_API_URL', 'http://core-api:8000')),
    inventoryUrl: trimSlash(str(env, 'INVENTORY_URL', 'http://inventory:8080')),
    httpTimeoutMs: int(env, 'HTTP_TIMEOUT_MS', 5000),
    carriers: {
      sandbox: {
        url: trimSlash(sandboxUrl),
        apiKey: str(env, 'CARRIER_SANDBOX_API_KEY', ''),
      },
      fastfreight: {
        enabled: bool(env, 'FASTFREIGHT_ENABLED', false),
        url: trimSlash(str(env, 'FASTFREIGHT_URL', 'https://api.fastfreight.example/v2')),
        apiKey: str(env, 'FASTFREIGHT_API_KEY', ''),
        accountNumber: str(env, 'FASTFREIGHT_ACCOUNT', ''),
      },
    },
    trackingPollSeconds: int(env, 'TRACKING_POLL_SECONDS', 10),
    labelRetrySeconds: int(env, 'LABEL_RETRY_SECONDS', 30),
    labelMaxAttempts: 5,
    outboxPollMs: int(env, 'OUTBOX_POLL_MS', 1000),
    defaultOriginCountry: str(env, 'DEFAULT_ORIGIN_COUNTRY', 'NL'),
    fallbackUnitWeightGrams: 500,
  };
}

export function loadSandboxConfig(env: Env = process.env): SandboxConfig {
  const pickupSeconds = int(env, 'SANDBOX_PICKUP_SECONDS', 15);
  const transitSeconds = int(env, 'SANDBOX_TRANSIT_SECONDS', 45);
  const deliverySeconds = int(env, 'SANDBOX_DELIVERY_SECONDS', 120);
  if (!(pickupSeconds <= transitSeconds && transitSeconds <= deliverySeconds)) {
    throw new Error('SANDBOX_PICKUP_SECONDS <= SANDBOX_TRANSIT_SECONDS <= SANDBOX_DELIVERY_SECONDS must hold');
  }
  return {
    logLevel: str(env, 'LOG_LEVEL', 'info'),
    port: int(env, 'SANDBOX_PORT', 3900),
    apiKey: str(env, 'SANDBOX_API_KEY', ''),
    pickupSeconds,
    transitSeconds,
    deliverySeconds,
    labelFailureRate: Math.min(1, Number(env.SANDBOX_LABEL_FAILURE_RATE || 0) || 0),
    trackingUrlBase: trimSlash(str(env, 'SANDBOX_TRACKING_URL_BASE', 'http://carrier-sandbox:3900/track')),
  };
}

/** Country a warehouse ships from; used as rate-shopping origin. */
const WAREHOUSE_COUNTRY: Record<string, string> = {
  AMS1: 'NL',
  LEJ1: 'DE',
};

export function originCountry(warehouseCode: string | null | undefined, fallback: string): string {
  if (!warehouseCode) return fallback;
  return WAREHOUSE_COUNTRY[warehouseCode.toUpperCase()] ?? fallback;
}
