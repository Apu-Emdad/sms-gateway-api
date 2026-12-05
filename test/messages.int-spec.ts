import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaService } from '../src/infra/prisma/prisma.service.js';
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

  const sendBatch = (messages: object[]) =>
    request(app.getHttpServer())
      .post('/v1/messages/batch')
      .set('X-API-Key', ACME_KEY)
      .send({ messages });

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  it('accepts a message, charges it once and writes the ledger and event', async () => {
    const res = await send(OTP).expect(202);
    expect(res.body.data).toMatchObject({
      status: 'ACCEPTED',
      encoding: 'GSM7',
      segments: 1,
      price: 35,
    });

    const message = await prisma.message.findUniqueOrThrow({
      where: { uid: res.body.data.uid },
      include: { events: true, ledgerEntries: true },
    });
    expect(message.events.map((event) => event.status)).toEqual(['ACCEPTED']);
    expect(message.ledgerEntries).toMatchObject([
      { type: 'CHARGE', amount: 35 },
    ]);

    const billing = await billingOf(prisma, 'Acme Bank');
    expect(billing.balance).toBe(billing.openingBalance - 35);
    expect(billing.balance).toBe(billing.openingBalance - billing.ledgerSum);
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

  it('returns 422 for the same Idempotency-Key with a different body', async () => {
    await send(OTP, 'otp-123').expect(202);
    const res = await send({ ...OTP, text: 'Another text' }, 'otp-123').expect(
      422,
    );

    expect(res.body.message).toMatch(/different request/);
    expect(await prisma.message.count()).toBe(1);
  });

  it('creates one message when the same Idempotency-Key is sent 5 times at once', async () => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => send(OTP, 'otp-parallel')),
    );

    expect(responses.map((res) => res.status)).toEqual([
      202, 202, 202, 202, 202,
    ]);
    expect(new Set(responses.map((res) => res.body.data.uid)).size).toBe(1);
    expect(await prisma.message.count()).toBe(1);
    expect((await billingOf(prisma, 'Acme Bank')).ledgerCount).toBe(1);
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

  it('accepts a batch and charges the total', async () => {
    const res = await sendBatch([
      OTP,
      { ...OTP, to: '+971501234567' },
      { ...OTP, text: 'a'.repeat(161) },
    ]).expect(202);

    expect(res.body.data).toMatchObject({
      count: 3,
      totalPrice: 35 + 120 + 70,
    });
    expect(await prisma.message.count()).toBe(3);
    const billing = await billingOf(prisma, 'Acme Bank');
    expect(billing.balance).toBe(billing.openingBalance - 225);
  });

  it('rejects the whole batch when one item is invalid, and creates nothing', async () => {
    const res = await sendBatch([OTP, { ...OTP, to: '01711000001' }]).expect(
      400,
    );

    expect(res.body.data).toEqual([
      'messages.1.to must be an E.164 phone number, e.g. +8801711000001',
    ]);
    expect(await prisma.message.count()).toBe(0);
  });

  it('rejects a batch that costs more than the balance, and creates nothing', async () => {
    await resetDatabase(prisma, { acme: 50 });

    await sendBatch([OTP, OTP]).expect(402);

    expect(await prisma.message.count()).toBe(0);
    expect((await billingOf(prisma, 'Acme Bank')).balance).toBe(50);
  });

  it('rejects a destination with no price, and creates nothing', async () => {
    const res = await send({ ...OTP, to: '+12025550123' }).expect(400);

    expect(res.body.data).toEqual([
      'to: no price for destination +12025550123',
    ]);
    expect(await prisma.message.count()).toBe(0);
  });

  it('quotes a message without sending or charging', async () => {
    const quoteOf = (body: object) =>
      request(app.getHttpServer())
        .post('/v1/messages/quote')
        .set('X-API-Key', ACME_KEY)
        .send(body);

    const gsm = await quoteOf({ to: OTP.to, text: 'a'.repeat(161) });
    expect(gsm.status).toBe(200);
    expect(gsm.body.data).toEqual({
      encoding: 'GSM7',
      units: 161,
      segments: 2,
      pricePerSegment: 35,
      price: 70,
    });

    const ucs2 = await quoteOf({ to: '+971501234567', text: 'مرحبا' });
    expect(ucs2.body.data).toMatchObject({
      encoding: 'UCS2',
      segments: 1,
      price: 120,
    });

    expect((await quoteOf({ to: '+12025550123', text: 'hi' })).status).toBe(
      400,
    );

    const billing = await billingOf(prisma, 'Acme Bank');
    expect(billing.balance).toBe(billing.openingBalance);
    expect(await prisma.message.count()).toBe(0);
  });
});
