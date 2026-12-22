import { ServiceUnavailableException } from '@nestjs/common';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { HealthController, HealthResponse } from './health.controller';

function createMocks(options?: {
  dbError?: Error;
  redisResponse?: string;
  redisError?: Error;
  redisPromise?: Promise<string>;
}) {
  const prisma = {
    $queryRaw: options?.dbError
      ? jest.fn().mockRejectedValue(options.dbError)
      : jest.fn().mockResolvedValue([{ '?column?': 1 }]),
  } as unknown as PrismaService;

  const ping = options?.redisPromise
    ? jest.fn().mockReturnValue(options.redisPromise)
    : options?.redisError
      ? jest.fn().mockRejectedValue(options.redisError)
      : jest.fn().mockResolvedValue(options?.redisResponse ?? 'PONG');

  const billingQueue = {
    client: Promise.resolve({ ping }),
  } as unknown as Queue;

  return { prisma, billingQueue, ping };
}

describe('HealthController', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns ok status when database and redis are up', async () => {
    const { prisma, billingQueue, ping } = createMocks();
    const controller = new HealthController(prisma, billingQueue);

    const result = await controller.check();

    expect(ping).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('ok');
    expect(result.service).toBe('proptech-backend');
    expect(result.database).toBe('up');
    expect(result.redis).toBe('up');
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
    expect(result.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it('throws 503 with database down and redis up when database fails', async () => {
    const { prisma, billingQueue } = createMocks({
      dbError: new Error('db unavailable'),
    });
    const controller = new HealthController(prisma, billingQueue);

    let caughtError: unknown;
    try {
      await controller.check();
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(ServiceUnavailableException);
    const body = (
      caughtError as ServiceUnavailableException
    ).getResponse() as HealthResponse;
    expect(body.status).toBe('error');
    expect(body.database).toBe('down');
    expect(body.redis).toBe('up');
  });

  it('throws 503 with redis down and database up when redis ping fails', async () => {
    const { prisma, billingQueue } = createMocks({
      redisError: new Error('redis unavailable'),
    });
    const controller = new HealthController(prisma, billingQueue);

    let caughtError: unknown;
    try {
      await controller.check();
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(ServiceUnavailableException);
    const body = (
      caughtError as ServiceUnavailableException
    ).getResponse() as HealthResponse;
    expect(body.status).toBe('error');
    expect(body.database).toBe('up');
    expect(body.redis).toBe('down');
  });

  it('throws 503 with redis down when redis ping returns unexpected response', async () => {
    const { prisma, billingQueue } = createMocks({
      redisResponse: 'ERR',
    });
    const controller = new HealthController(prisma, billingQueue);

    let caughtError: unknown;
    try {
      await controller.check();
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(ServiceUnavailableException);
    const body = (
      caughtError as ServiceUnavailableException
    ).getResponse() as HealthResponse;
    expect(body.status).toBe('error');
    expect(body.database).toBe('up');
    expect(body.redis).toBe('down');
  });

  it('throws 503 with redis down when redis ping times out', async () => {
    jest.useFakeTimers();
    const { prisma, billingQueue } = createMocks({
      redisPromise: new Promise<string>(() => undefined),
    });
    const controller = new HealthController(prisma, billingQueue);

    const checkPromise = controller.check();
    const expectation = expect(checkPromise).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    await jest.advanceTimersByTimeAsync(2000);
    await expectation;

    let caughtError: unknown;
    try {
      await checkPromise;
    } catch (error) {
      caughtError = error;
    }

    const body = (
      caughtError as ServiceUnavailableException
    ).getResponse() as HealthResponse;
    expect(body.status).toBe('error');
    expect(body.database).toBe('up');
    expect(body.redis).toBe('down');
  });
});
