import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import { RedisService } from '@app/infra/redis/redis.service.js';
import {
  CarrierClient,
  type CarrierOutput,
} from '../apps/worker/src/carrier.client.js';
import { WorkerModule } from '../apps/worker/src/worker.module.js';
import { WorkerService } from '../apps/worker/src/worker.service.js';
import { billingOf, resetDatabase, seedMessage } from './int/test-app.js';

// stands in for the carrier: each test sets the next outcome
const carrier = {
  next: { kind: 'accepted', carrierId: 'c-1' } as CarrierOutput,
  submit: () => Promise.resolve(carrier.next),
};

describe('Worker (integration)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let worker: WorkerService;

  beforeAll(async () => {
    // not initialised, so the slot loops never start; tests drive processNext()
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(CarrierClient)
      .useValue(carrier)
      .compile();
    prisma = moduleRef.get(PrismaService);
    worker = moduleRef.get(WorkerService);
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
    // not due yet, so nothing to claim right now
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
});
