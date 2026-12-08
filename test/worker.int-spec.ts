import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import { RedisService } from '@app/infra/redis/redis.service.js';
import {
  CarrierClient,
  type CarrierOutput,
} from '../apps/worker/src/carrier.client.js';
import { QueueService } from '../apps/worker/src/queue.service.js';
import { RateLimiterService } from '../apps/worker/src/rate-limiter.service.js';
import type { WorkerEnv } from '../apps/worker/src/worker.env.js';
import { WorkerModule } from '../apps/worker/src/worker.module.js';
import { WorkerService } from '../apps/worker/src/worker.service.js';
import { billingOf, resetDatabase, seedMessage } from './int/test-app.js';

// Stands in for the carrier: each test sets the next outcome
const carrier = {
  next: { kind: 'accepted', carrierId: 'c-1' } as CarrierOutput,
  submit: () => Promise.resolve(carrier.next),
};

describe('Worker (integration)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let worker: WorkerService;
  let queue: QueueService;

  beforeAll(async () => {
    // Not initialised, so the slot loops never start; tests drive processNext()
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(CarrierClient)
      .useValue(carrier)
      .compile();
    prisma = moduleRef.get(PrismaService);
    worker = moduleRef.get(WorkerService);
    queue = moduleRef.get(QueueService);
  });

  afterAll(async () => {
    await moduleRef.get(RedisService).quit();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  const messageById = (id: bigint) =>
    prisma.message.findUniqueOrThrow({
      where: { id },
      include: { events: { orderBy: { id: 'asc' } } },
    });

  it.each([
    ['503', { kind: 'retry', reason: 'HTTP 503' }],
    ['429', { kind: 'retry', reason: 'HTTP 429' }],
    ['a timeout', { kind: 'retry', reason: 'timeout after 3000 ms' }],
  ] as const)('retries %s later and does not refund', async (_, outcome) => {
    const seeded = await seedMessage(prisma, 'Acme Bank');
    carrier.next = outcome;

    expect(await worker.processNext()).toBe(true);

    const message = await messageById(seeded.id);
    expect(message).toMatchObject({
      status: 'QUEUED',
      attempts: 1,
      lockedUntil: null,
      lastError: outcome.reason,
    });
    expect(message.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    // Not due yet, so nothing to claim right now
    expect(await worker.processNext()).toBe(false);

    const billing = await billingOf(prisma, 'Acme Bank');
    expect(billing.ledgerCount).toBe(1);
    expect(billing.balance).toBe(billing.openingBalance - 35);
  });

  it('does not retry a 400: FAILED and refunded once', async () => {
    const seeded = await seedMessage(prisma, 'Acme Bank');
    carrier.next = { kind: 'rejected', reason: 'HTTP 400 INVALID_DESTINATION' };

    await worker.processNext();

    const message = await messageById(seeded.id);
    expect(message.status).toBe('FAILED');
    expect(message.events.at(-1)?.status).toBe('FAILED');
    expect(await worker.processNext()).toBe(false);

    const billing = await billingOf(prisma, 'Acme Bank');
    expect(billing.balance).toBe(billing.openingBalance);
    expect(billing.balance).toBe(billing.openingBalance - billing.ledgerSum);
    expect(
      await prisma.ledgerEntry.count({
        where: { messageId: seeded.id, type: 'REFUND' },
      }),
    ).toBe(1);
  });

  it('fails and refunds when the last attempt is retried', async () => {
    const maxAttempts = moduleRef
      .get<ConfigService<WorkerEnv, true>>(ConfigService)
      .get('WORKER_MAX_ATTEMPTS', { infer: true });
    const seeded = await seedMessage(prisma, 'Acme Bank', {
      attempts: maxAttempts - 1,
    });
    carrier.next = { kind: 'retry', reason: 'HTTP 503' };

    await worker.processNext();

    const message = await messageById(seeded.id);
    expect(message).toMatchObject({ status: 'FAILED', attempts: maxAttempts });
    const billing = await billingOf(prisma, 'Acme Bank');
    expect(billing.balance).toBe(billing.openingBalance);
  });

  it('marks a 200 SUBMITTED with the carrier_id', async () => {
    const seeded = await seedMessage(prisma, 'Acme Bank');
    carrier.next = { kind: 'accepted', carrierId: 'c-200' };

    await worker.processNext();

    const message = await messageById(seeded.id);
    expect(message).toMatchObject({
      status: 'SUBMITTED',
      carrierId: 'c-200',
      lockedUntil: null,
    });
    expect(message.events.map((event) => event.status)).toEqual(['SUBMITTED']);
  });

  it('applies a DLR that arrived before the submit response', async () => {
    const seeded = await seedMessage(prisma, 'Acme Bank');
    await prisma.pendingDlr.create({
      data: {
        carrierId: 'c-early',
        status: 'DELIVRD',
        carrierTimestamp: new Date(),
      },
    });
    carrier.next = { kind: 'accepted', carrierId: 'c-early' };

    await worker.processNext();

    const message = await messageById(seeded.id);
    expect(message.status).toBe('DELIVERED');
    expect(message.events.map((event) => event.status)).toEqual([
      'SUBMITTED',
      'DELIVERED',
    ]);
    expect(await prisma.pendingDlr.count()).toBe(0);
  });

  it("claims a crashed worker's message again once its lease runs out", async () => {
    const leased = await seedMessage(prisma, 'Acme Bank', {
      attempts: 1,
      lockedUntil: new Date(Date.now() + 60_000),
    });
    expect(await queue.claimNext()).toBeNull();

    await prisma.message.update({
      where: { id: leased.id },
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    const claimed = await queue.claimNext();
    expect(claimed?.id).toBe(leased.id);
    expect(claimed?.attempts).toBe(2);
  });

  it("serves an Acme OTP next, even behind ShopFast's older backlog", async () => {
    for (let i = 0; i < 20; i++) await seedMessage(prisma, 'ShopFast');
    const shopFast = await prisma.tenant.findUniqueOrThrow({
      where: { name: 'ShopFast' },
    });
    for (let i = 0; i < 3; i++) {
      expect((await queue.claimNext())?.tenantId).toBe(shopFast.id);
    }

    const otp = await seedMessage(prisma, 'Acme Bank');

    expect((await queue.claimNext())?.id).toBe(otp.id);
    expect((await queue.claimNext())?.tenantId).toBe(shopFast.id);
  });

  it('keeps two workers together within the submits-per-second limit', async () => {
    const config = moduleRef.get<ConfigService<WorkerEnv, true>>(ConfigService);
    const limit = config.get('WORKER_RATE_LIMIT_PER_SECOND', { infer: true });
    const redis = moduleRef.get(RedisService);
    await redis.del('carrier:next-submit-at');

    // Two limiters stand for two worker processes sharing one Redis
    const workers = [
      new RateLimiterService(redis, config),
      new RateLimiterService(redis, config),
    ];
    const times: number[] = [];
    await Promise.all(
      Array.from({ length: limit * 2 }, (_, i) =>
        workers[i % 2].waitForSlot().then(() => times.push(performance.now())),
      ),
    );

    times.sort((a, b) => a - b);
    // Submit i and submit i + limit must be a second apart, or one window holds too many
    for (let i = 0; i + limit < times.length; i++) {
      expect(times[i + limit] - times[i]).toBeGreaterThanOrEqual(990);
    }
  });
});
