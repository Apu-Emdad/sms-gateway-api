import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaService } from '@app/infra/prisma/prisma.service.js';
import {
  ACME_KEY,
  billingOf,
  createTestApp,
  resetDatabase,
} from './int/test-app.js';

const OTP = { to: '+8801711000001', from: 'ACME', text: 'Your OTP is 123456' };

describe('Send API (integration)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  const send = (body: object, idempotencyKey?: string) => {
    const req = request(app.getHttpServer())
      .post('/v1/messages')
      .set('X-API-Key', ACME_KEY);
    if (idempotencyKey) req.set('Idempotency-Key', idempotencyKey);
    return req.send(body);
  };

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  it('creates one message and one charge for the same Idempotency-Key sent twice', async () => {
    const first = await send(OTP, 'otp-123').expect(202);
    const second = await send(OTP, 'otp-123').expect(202);

    expect(second.body).toEqual(first.body);
    expect(await prisma.message.count()).toBe(1);
    const billing = await billingOf(prisma, 'Acme Bank');
    expect(billing.ledgerCount).toBe(1);
    expect(billing.balance).toBe(billing.openingBalance - 35);
  });

  it('never lets concurrent sends take the balance below zero', async () => {
    // 100 pays for 2 messages of 35; 10 sends at once
    await resetDatabase(prisma, { acme: 100 });

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => send(OTP)),
    );
    const statuses = responses.map((res) => res.status);

    expect(statuses.filter((status) => status === 202)).toHaveLength(2);
    expect(statuses.filter((status) => status === 402)).toHaveLength(8);
    expect(await prisma.message.count()).toBe(2);

    const billing = await billingOf(prisma, 'Acme Bank');
    expect(billing.balance).toBe(30);
    expect(billing.balance).toBe(billing.openingBalance - billing.ledgerSum);
  });
});
