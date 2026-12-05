import { and, asc, eq, lte } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { AppEnv } from '../../config/env.js';
import type { Database } from '../database/client.js';
import { outboxEvents } from '../database/schema/index.js';
import type { MetricsRegistry } from '../observability/metrics.registry.js';
import type { RealtimeHub } from './socket-server.js';

/**
 * Polls pending transactional outbox rows and fans them out to Socket.IO rooms.
 * Designed for at-least-once delivery with exponential backoff and dead-lettering.
 */
export class OutboxDispatcherWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly env: AppEnv,
    private readonly db: Database,
    private readonly hub: RealtimeHub,
    private readonly metrics: MetricsRegistry,
    private readonly logger: FastifyBaseLogger
  ) {}

  public start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, this.env.OUTBOX_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async tick(): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    let processed = 0;

    try {
      const now = new Date();
      const rows = await this.db
        .select()
        .from(outboxEvents)
        .where(and(eq(outboxEvents.status, 'pending'), lte(outboxEvents.nextAttemptAt, now)))
        .orderBy(asc(outboxEvents.createdAt))
        .limit(this.env.OUTBOX_BATCH_SIZE);

      for (const row of rows) {
        try {
          this.hub.publishOutboxEvent(row.eventType, row.aggregateId, row.payload);
          await this.db
            .update(outboxEvents)
            .set({ status: 'published', publishedAt: new Date() })
            .where(eq(outboxEvents.id, row.id));
          this.metrics.recordOutboxPublished();
          processed += 1;
        } catch (err) {
          const nextAttempts = row.attempts + 1;
          const isDead = nextAttempts >= this.env.OUTBOX_MAX_ATTEMPTS;
          const backoffMs = Math.min(30_000, 500 * 2 ** nextAttempts);

          await this.db
            .update(outboxEvents)
            .set({
              attempts: nextAttempts,
              status: isDead ? 'dead_letter' : 'pending',
              nextAttemptAt: new Date(Date.now() + backoffMs),
              lastError: err instanceof Error ? err.message : 'Unknown publish error',
            })
            .where(eq(outboxEvents.id, row.id));

          if (isDead) {
            this.metrics.recordOutboxDeadLetter();
            this.logger.error({ outboxId: row.id, eventType: row.eventType }, 'Outbox event moved to dead_letter');
          } else {
            this.metrics.recordOutboxFailed();
          }
        }
      }
    } catch (err) {
      this.logger.error({ err }, 'Outbox dispatcher poll failed');
    } finally {
      this.running = false;
    }

    return processed;
  }
}
