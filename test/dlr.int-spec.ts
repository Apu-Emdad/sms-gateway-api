import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaService } from '@app/infra/prisma/prisma.service.js';
import { StatusPublisher } from '@app/infra/redis/status-publisher.service.js';
import { OutcomeService } from '../apps/worker/src/outcome.service.js';
import type { ClaimedMessage } from '../apps/worker/src/queue.service.js';
import { createTestApp, resetDatabase, seedMessage } from './int/test-app.js';

const sign = (body: string) =>
  createHmac('sha256', process.env.DLR_SECRET ?? '')
    .update(body)
    .digest('hex');

const dlrBody = (carrierId: string, status = 'DELIVRD') =>
  JSON.stringify({
    carrier_id: carrierId,
    status,
    timestamp: new Date().toISOString(),
  });

describe('DLR endpoint (integration)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let outcomes: OutcomeService;

  // Sends the body exactly as given, so the signature matches the raw bytes
  const postDlr = (body: string, signature: string | null = sign(body)) => {
    const req = request(app.getHttpServer())
      .post('/carrier/dlr')
      .set('Content-Type', 'application/json');
    if (signature !== null) req.set('X-Signature', signature);
    return req.send(body);
  };

  // A seeded message, SUBMITTED by the worker's own code
  const submitted = async (carrierId: string) => {
    const message = await seedMessage(prisma, 'Acme Bank');
    await outcomes.markSubmitted(
      { ...message, attempts: 1 } as ClaimedMessage,
      carrierId,
    );
    return message;
  };

  const messageById = (id: bigint) =>
    prisma.message.findUniqueOrThrow({
      where: { id },
      include: { events: { orderBy: { id: 'asc' } } },
    });

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
    outcomes = new OutcomeService(
      prisma,
      app.get(ConfigService),
      app.get(StatusPublisher),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  it('moves a SUBMITTED message to its final status, with no refund', async () => {
    const message = await submitted('c-1');

    const res = await postDlr(dlrBody('c-1', 'UNDELIV'));

    expect(res.status).toBe(200);
    const saved = await messageById(message.id);
    expect(saved.status).toBe('UNDELIVERED');
    expect(saved.completedAt).not.toBeNull();
    expect(saved.events.map((event) => event.status)).toEqual([
      'SUBMITTED',
      'UNDELIVERED',
    ]);
    expect(
      await prisma.ledgerEntry.count({
        where: { messageId: message.id, type: 'REFUND' },
      }),
    ).toBe(0);
  });

  it('keeps a DLR that arrives before the submit response, then applies it', async () => {
    const message = await seedMessage(prisma, 'Acme Bank');

    const res = await postDlr(dlrBody('c-early'));
    expect(res.status).toBe(200);
    expect(await prisma.pendingDlr.count()).toBe(1);
    expect((await messageById(message.id)).status).toBe('ACCEPTED');

    // The submit response arrives: the worker saves the carrier_id
    await outcomes.markSubmitted(
      { ...message, attempts: 1 } as ClaimedMessage,
      'c-early',
    );

    const saved = await messageById(message.id);
    expect(saved.status).toBe('DELIVERED');
    expect(saved.events.map((event) => event.status)).toEqual([
      'SUBMITTED',
      'DELIVERED',
    ]);
    expect(await prisma.pendingDlr.count()).toBe(0);
  });

  it('ignores a duplicate DLR and a later different one', async () => {
    const message = await submitted('c-dup');
    const body = dlrBody('c-dup');

    expect((await postDlr(body)).status).toBe(200);
    expect((await postDlr(body)).status).toBe(200);
    expect((await postDlr(dlrBody('c-dup', 'EXPIRED'))).status).toBe(200);

    const saved = await messageById(message.id);
    expect(saved.status).toBe('DELIVERED');
    expect(saved.events.map((event) => event.status)).toEqual([
      'SUBMITTED',
      'DELIVERED',
    ]);
  });

  it.each([
    ['a missing signature', null],
    ['a wrong signature', sign('another body')],
    ['a signature that is not hex', 'not-a-signature'],
  ])('rejects %s with 401 and changes nothing', async (_, signature) => {
    const message = await submitted('c-bad');
    const body = dlrBody('c-bad');

    const res = await postDlr(body, signature);

    expect(res.status).toBe(401);
    expect((await messageById(message.id)).status).toBe('SUBMITTED');
    // Unknown carrier_id too: nothing stored as pending
    expect((await postDlr(dlrBody('c-unknown'), signature)).status).toBe(401);
    expect(await prisma.pendingDlr.count()).toBe(0);
  });

  it('rejects a signed but invalid body with 400', async () => {
    const res = await postDlr(dlrBody('c-1', 'DELIVERED'));

    expect(res.status).toBe(400);
    expect(await prisma.pendingDlr.count()).toBe(0);
  });
});
