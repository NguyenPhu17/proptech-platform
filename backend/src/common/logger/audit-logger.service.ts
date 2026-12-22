import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

export type AuditStatus = 'SUCCESS' | 'FAILURE' | 'DENIED';

export interface AuditLogPayload {
  userId: string | null;
  action: string;
  resource: string;
  requestId: string;
  status: AuditStatus | string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditLoggerService {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(AuditLoggerService.name);
  }

  log(payload: AuditLogPayload): void {
    const entry: Record<string, unknown> = {
      logType: 'audit',
      userId: payload.userId,
      action: payload.action,
      resource: payload.resource,
      requestId: payload.requestId,
      status: payload.status,
    };

    if (payload.metadata !== undefined) {
      entry.metadata = payload.metadata;
    }

    if (payload.status === 'FAILURE' || payload.status === 'DENIED') {
      this.logger.warn(entry, 'audit_event');
      return;
    }

    this.logger.info(entry, 'audit_event');
  }
}
