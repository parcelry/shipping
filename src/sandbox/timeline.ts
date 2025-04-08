export interface TimelineConfig {
  pickupSeconds: number;
  transitSeconds: number;
  deliverySeconds: number;
}

export type SandboxStatus = 'label_created' | 'picked_up' | 'in_transit' | 'delivered' | 'voided';

export interface SandboxEvent {
  status: SandboxStatus;
  description: string;
  location: string | null;
  occurred_at: string;
}

export interface TimelineContext {
  origin?: string | null;
  destination?: string | null;
  voidedAt?: Date | null;
}

interface Stage {
  status: SandboxStatus;
  offsetSeconds: number;
  description: string;
  location: (ctx: TimelineContext) => string | null;
}

function stages(cfg: TimelineConfig): Stage[] {
  return [
    {
      status: 'label_created',
      offsetSeconds: 0,
      description: 'Shipping label created',
      location: () => null,
    },
    {
      status: 'picked_up',
      offsetSeconds: cfg.pickupSeconds,
      description: 'Picked up by carrier',
      location: (ctx) => ctx.origin ?? 'Origin facility',
    },
    {
      status: 'in_transit',
      offsetSeconds: cfg.transitSeconds,
      description: 'Departed sorting centre',
      location: () => 'Sorting centre',
    },
    {
      status: 'delivered',
      offsetSeconds: cfg.deliverySeconds,
      description: 'Delivered',
      location: (ctx) => ctx.destination ?? 'Destination',
    },
  ];
}

/**
 * Everything that has happened to a parcel by `now`, derived purely from the
 * purchase time. All offsets are measured from label purchase.
 */
export function timelineAt(purchasedAt: Date, now: Date, cfg: TimelineConfig, ctx: TimelineContext = {}): SandboxEvent[] {
  const events: SandboxEvent[] = [];
  const cutoff = ctx.voidedAt && ctx.voidedAt <= now ? ctx.voidedAt : now;
  for (const stage of stages(cfg)) {
    const at = new Date(purchasedAt.getTime() + stage.offsetSeconds * 1000);
    if (at > cutoff) break;
    events.push({
      status: stage.status,
      description: stage.description,
      location: stage.location(ctx),
      occurred_at: at.toISOString(),
    });
  }
  if (ctx.voidedAt && ctx.voidedAt <= now) {
    events.push({
      status: 'voided',
      description: 'Label voided by shipper',
      location: null,
      occurred_at: ctx.voidedAt.toISOString(),
    });
  }
  return events;
}

export function statusAt(purchasedAt: Date, now: Date, cfg: TimelineConfig, ctx: TimelineContext = {}): SandboxStatus | null {
  const events = timelineAt(purchasedAt, now, cfg, ctx);
  return events.length ? events[events.length - 1].status : null;
}
