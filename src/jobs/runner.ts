import { Logger, errInfo } from '../logger';

export interface Job {
  name: string;
  intervalMs: number;
  run: () => Promise<void>;
}

/**
 * Runs jobs on fixed intervals. A job never overlaps with itself: the next
 * run is scheduled after the previous one finished.
 */
export class JobRunner {
  private timers = new Map<string, NodeJS.Timeout>();
  private running = new Set<Promise<void>>();
  private stopped = false;

  constructor(private readonly log: Logger) {}

  add(job: Job): void {
    const tick = () => {
      if (this.stopped) return;
      const started = Date.now();
      const run = job
        .run()
        .catch((err) => this.log.error({ job: job.name, err: errInfo(err) }, 'job failed'))
        .finally(() => {
          this.running.delete(run);
          this.log.trace({ job: job.name, ms: Date.now() - started }, 'job run finished');
          if (!this.stopped) this.timers.set(job.name, setTimeout(tick, job.intervalMs));
        });
      this.running.add(run);
    };
    this.timers.set(job.name, setTimeout(tick, Math.min(job.intervalMs, 1000)));
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    await Promise.allSettled([...this.running]);
  }
}
