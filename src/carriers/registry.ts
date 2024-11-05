import { AppConfig } from '../config';
import { Logger, errInfo } from '../logger';
import { FastFreightAdapter } from './fastfreight';
import { SandboxCarrierAdapter } from './sandbox';
import { CarrierAdapter, CarrierInfo, Rate, RateRequest } from './types';

export class CarrierRegistry {
  constructor(
    private readonly adapters: CarrierAdapter[],
    private readonly log?: Logger,
  ) {}

  list(): CarrierInfo[] {
    return this.adapters.flatMap((a) => a.carriers());
  }

  /** The adapter that serves a carrier code, e.g. `northwind` -> sandbox. */
  forCarrier(carrier: string): CarrierAdapter | null {
    return this.adapters.find((a) => a.carriers().some((c) => c.code === carrier)) ?? null;
  }

  byName(name: string): CarrierAdapter | null {
    return this.adapters.find((a) => a.name === name) ?? null;
  }

  /**
   * Collects rates from every adapter. One adapter being down must not stop
   * us from shipping with the others, so failures are only logged unless
   * every adapter failed.
   */
  async shop(req: RateRequest): Promise<Rate[]> {
    const results = await Promise.allSettled(this.adapters.map((a) => a.getRates(req)));
    const rates: Rate[] = [];
    let firstError: unknown = null;
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        rates.push(...result.value);
      } else {
        firstError = firstError ?? result.reason;
        this.log?.warn({ adapter: this.adapters[i].name, err: errInfo(result.reason) }, 'rate request failed');
      }
    });
    if (rates.length === 0 && firstError) throw firstError;
    return rates;
  }
}

export function buildCarrierRegistry(config: AppConfig, log?: Logger): CarrierRegistry {
  const adapters: CarrierAdapter[] = [
    new SandboxCarrierAdapter({
      url: config.carriers.sandbox.url,
      apiKey: config.carriers.sandbox.apiKey,
      timeoutMs: config.httpTimeoutMs,
    }),
  ];
  if (config.carriers.fastfreight.enabled) {
    adapters.push(
      new FastFreightAdapter({
        url: config.carriers.fastfreight.url,
        apiKey: config.carriers.fastfreight.apiKey,
        accountNumber: config.carriers.fastfreight.accountNumber,
        timeoutMs: config.httpTimeoutMs,
      }),
    );
  }
  return new CarrierRegistry(adapters, log);
}
