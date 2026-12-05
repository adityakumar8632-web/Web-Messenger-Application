export interface PoolMetricsSnapshot {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
}

export interface OperationalMetricsSnapshot {
  timestamp: string;
  uptimeSeconds: number;
  http: {
    totalRequests: number;
    errorResponses5xx: number;
    errorResponses4xx: number;
    avgLatencyMs: number;
  };
  realtime: {
    activeSockets: number;
  };
  outbox: {
    publishedTotal: number;
    failedTotal: number;
    deadLetterTotal: number;
  };
  databasePool: PoolMetricsSnapshot;
}

export class MetricsRegistry {
  private totalRequests = 0;
  private errorResponses5xx = 0;
  private errorResponses4xx = 0;
  private cumulativeLatencyMs = 0;
  private activeSockets = 0;
  private outboxPublished = 0;
  private outboxFailed = 0;
  private outboxDeadLetter = 0;

  public recordHttpRequest(statusCode: number, durationMs: number): void {
    this.totalRequests += 1;
    this.cumulativeLatencyMs += durationMs;
    if (statusCode >= 500) {
      this.errorResponses5xx += 1;
    } else if (statusCode >= 400) {
      this.errorResponses4xx += 1;
    }
  }

  public setActiveSockets(count: number): void {
    this.activeSockets = Math.max(0, count);
  }

  public recordOutboxPublished(): void {
    this.outboxPublished += 1;
  }

  public recordOutboxFailed(): void {
    this.outboxFailed += 1;
  }

  public recordOutboxDeadLetter(): void {
    this.outboxDeadLetter += 1;
  }

  public snapshot(poolStats: PoolMetricsSnapshot): OperationalMetricsSnapshot {
    const avgLatencyMs =
      this.totalRequests === 0
        ? 0
        : Number((this.cumulativeLatencyMs / this.totalRequests).toFixed(2));

    return {
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      http: {
        totalRequests: this.totalRequests,
        errorResponses5xx: this.errorResponses5xx,
        errorResponses4xx: this.errorResponses4xx,
        avgLatencyMs,
      },
      realtime: {
        activeSockets: this.activeSockets,
      },
      outbox: {
        publishedTotal: this.outboxPublished,
        failedTotal: this.outboxFailed,
        deadLetterTotal: this.outboxDeadLetter,
      },
      databasePool: poolStats,
    };
  }
}
