import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaService } from '../src/infra/prisma/prisma.service.js';
import {
  ACME_KEY,
  createTestApp,
  resetDatabase,
  SHOPFAST_KEY,
} from './int/test-app.js';

const OTP = { to: '+8801711000001', from: 'ACME', text: 'Your OTP is 123456' };

interface SseEvent {
  type: string;
  data: Record<string, unknown>;
}

/**
 * An open GET /v1/stream, read with fetch like the dashboard will.
 * next() returns the next event of the given type; close() ends the stream.
 */
async function openStream(baseUrl: string, apiKey: string) {
  const abort = new AbortController();
  const res = await fetch(`${baseUrl}/v1/stream`, {
    headers: { 'X-API-Key': apiKey },
    signal: abort.signal,
  });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';

  async function next(type: string): Promise<SseEvent> {
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const field = (name: string) =>
          block
            .split('\n')
            .find((line) => line.startsWith(`${name}: `))
            ?.slice(name.length + 2);
        const event = {
          type: field('event') ?? 'message',
          data: JSON.parse(field('data') ?? '{}') as Record<string, unknown>,
        };
        if (event.type === type) return event;
        continue;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('Stream ended');
      buffer += value;
    }
  }

  return {
    status: res.status,
    next,
    close: () => abort.abort(),
  };
}

describe('Read APIs and live stream (integration)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let baseUrl: string;

  const send = (apiKey: string, body: object) =>
    request(app.getHttpServer())
      .post('/v1/messages')
      .set('X-API-Key', apiKey)
      .send(body);

  const get = (apiKey: string, path: string) =>
    request(app.getHttpServer()).get(path).set('X-API-Key', apiKey);

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
    baseUrl = (await app.getUrl()).replace('[::1]', 'localhost');
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  it("lists only the caller's messages, newest first, with paging", async () => {
    for (let i = 1; i <= 3; i++) {
      await send(ACME_KEY, { ...OTP, client_ref: `order-${i}` });
    }
    await send(SHOPFAST_KEY, { ...OTP, from: 'SHOP' });

    const page1 = await get(ACME_KEY, '/v1/messages?limit=2');
    expect(page1.status).toBe(200);
    expect(page1.body.data).toMatchObject({ page: 1, limit: 2, total: 3 });
    expect(
      page1.body.data.items.map(
        (item: { clientRef: string }) => item.clientRef,
      ),
    ).toEqual(['order-3', 'order-2']);

    const page2 = await get(ACME_KEY, '/v1/messages?limit=2&page=2');
    expect(page2.body.data.items).toHaveLength(1);
    expect(page2.body.data.items[0]).toMatchObject({
      to: OTP.to,
      from: 'ACME',
      clientRef: 'order-1',
      status: 'ACCEPTED',
    });
    expect(page2.body.data.items[0]).not.toHaveProperty('tenantId');
  });

  it('filters by status, client_ref and date', async () => {
    const delivered = await send(ACME_KEY, { ...OTP, client_ref: 'a' });
    await send(ACME_KEY, { ...OTP, client_ref: 'b' });
    await prisma.message.update({
      where: { uid: delivered.body.data.uid },
      data: { status: 'DELIVERED' },
    });

    const byStatus = await get(ACME_KEY, '/v1/messages?status=DELIVERED');
    expect(byStatus.body.data.total).toBe(1);
    expect(byStatus.body.data.items[0].uid).toBe(delivered.body.data.uid);

    const byRef = await get(ACME_KEY, '/v1/messages?client_ref=b');
    expect(byRef.body.data.items[0].clientRef).toBe('b');

    const future = new Date(Date.now() + 60_000).toISOString();
    const fromFuture = await get(ACME_KEY, `/v1/messages?from=${future}`);
    expect(fromFuture.body.data.total).toBe(0);
    const toFuture = await get(ACME_KEY, `/v1/messages?to=${future}`);
    expect(toFuture.body.data.total).toBe(2);

    const bad = await get(ACME_KEY, '/v1/messages?status=SENT');
    expect(bad.status).toBe(400);
  });

  it('returns one message with its event history', async () => {
    const sent = await send(ACME_KEY, OTP);

    const res = await get(ACME_KEY, `/v1/messages/${sent.body.data.uid}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      uid: sent.body.data.uid,
      status: 'ACCEPTED',
      text: OTP.text,
    });
    expect(res.body.data.events).toEqual([
      { status: 'ACCEPTED', note: null, at: expect.any(String) },
    ]);
  });

  it("returns 404 for another tenant's message", async () => {
    const acmeMessage = await send(ACME_KEY, OTP);

    const res = await get(
      SHOPFAST_KEY,
      `/v1/messages/${acmeMessage.body.data.uid}`,
    );

    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Message not found');
    // Same answer as for an id that does not exist at all
    expect((await get(SHOPFAST_KEY, '/v1/messages/no-such-id')).status).toBe(
      404,
    );
  });

  it('returns the balance and a count per status', async () => {
    await send(ACME_KEY, OTP);
    await send(ACME_KEY, OTP);

    const res = await get(ACME_KEY, '/v1/balance');

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      name: 'Acme Bank',
      balance: res.body.data.openingBalance - 70,
      counts: {
        ACCEPTED: 2,
        QUEUED: 0,
        SUBMITTED: 0,
        DELIVERED: 0,
        UNDELIVERED: 0,
        EXPIRED: 0,
        FAILED: 0,
      },
    });
  });

  it('pushes status changes live, only to the tenant that owns them', async () => {
    const acme = await openStream(baseUrl, ACME_KEY);
    const shopFast = await openStream(baseUrl, SHOPFAST_KEY);
    try {
      expect(acme.status).toBe(200);
      await acme.next('ready');
      await shopFast.next('ready');

      const acmeMessage = await send(ACME_KEY, OTP);
      const shopFastMessage = await send(SHOPFAST_KEY, {
        ...OTP,
        from: 'SHOP',
      });

      expect((await acme.next('status')).data).toEqual({
        uid: acmeMessage.body.data.uid,
        status: 'ACCEPTED',
        at: expect.any(String),
      });
      // ShopFast's first event is its own message, so Acme's never reached it
      expect((await shopFast.next('status')).data.uid).toBe(
        shopFastMessage.body.data.uid,
      );
    } finally {
      acme.close();
      shopFast.close();
    }
  });

  it('needs an API key for the stream', async () => {
    const res = await fetch(`${baseUrl}/v1/stream`);
    expect(res.status).toBe(401);
  });
});
