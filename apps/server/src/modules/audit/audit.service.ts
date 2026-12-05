import type { Database } from '../../infrastructure/database/client.js';
import { auditEvents } from '../../infrastructure/database/schema/index.js';

export interface RecordAuditInput {
  organizationId?: string | null;
  actorUserId?: string | null;
  actorDeviceId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  requestId?: string | null;
}

export class AuditService {
  constructor(private readonly db: Database) {}

  public async record(input: RecordAuditInput): Promise<void> {
    await this.db.insert(auditEvents).values({
      organizationId: input.organizationId ?? null,
      actorUserId: input.actorUserId ?? null,
      actorDeviceId: input.actorDeviceId ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      metadata: input.metadata ?? {},
      ipAddress: input.ipAddress ?? null,
      requestId: input.requestId ?? null,
    });
  }
}
