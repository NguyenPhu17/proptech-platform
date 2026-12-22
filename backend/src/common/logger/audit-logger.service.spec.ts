import { PinoLogger } from 'nestjs-pino';
import { AuditLoggerService } from './audit-logger.service';

describe('AuditLoggerService', () => {
  const createLoggerMock = () =>
    ({
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
    }) as unknown as jest.Mocked<PinoLogger>;

  it('logs SUCCESS audit events at info level with standard fields', () => {
    const pinoLogger = createLoggerMock();
    const service = new AuditLoggerService(pinoLogger);

    service.log({
      userId: 'user-1',
      action: 'health.check',
      resource: 'system',
      requestId: 'req-123',
      status: 'SUCCESS',
      metadata: { source: 'test' },
    });

    expect(pinoLogger.setContext).toHaveBeenCalledWith('AuditLoggerService');
    expect(pinoLogger.info).toHaveBeenCalledWith(
      {
        logType: 'audit',
        userId: 'user-1',
        action: 'health.check',
        resource: 'system',
        requestId: 'req-123',
        status: 'SUCCESS',
        metadata: { source: 'test' },
      },
      'audit_event',
    );
  });

  it('logs FAILURE and DENIED audit events at warn level', () => {
    const pinoLogger = createLoggerMock();
    const service = new AuditLoggerService(pinoLogger);

    service.log({
      userId: null,
      action: 'auth.login',
      resource: 'auth',
      requestId: 'req-456',
      status: 'FAILURE',
    });

    expect(pinoLogger.warn).toHaveBeenCalledWith(
      {
        logType: 'audit',
        userId: null,
        action: 'auth.login',
        resource: 'auth',
        requestId: 'req-456',
        status: 'FAILURE',
      },
      'audit_event',
    );
  });
});
