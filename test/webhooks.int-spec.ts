import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { PrismaService } from '@app/infra/prisma/prisma.service.js';
import { OutcomeService } from '../apps/worker/src/outcome.service.js';
import type { ClaimedMessage } from '../apps/worker/src/queue.service.js';
import { WebhookService } from '../apps/worker/src/webhook.service.js';
import type { WorkerEnv } from '../apps/worker/src/worker.env.js';
import { WorkerModule } from '../apps/worker/src/worker.module.js';
import {
  ACME_KEY,
  createTestApp,
  resetDatabase,
  seedMessage,
} from './int/test-app.js';

/**
 * Stands in for a tenant's server. Each test sets how it answers;
 * every request body it gets is kept in `received`.
 */
const tenantServer = {
  answer: 'ok' as 'ok' | 'error' | 'slow',
  received: [] as Record<string, unknown>[],
};

describe('Webhooks (integration)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let workerRef: TestingModule;
  let outcomes: OutcomeService;
  let webhooks: WebhookService;
  let server: Server;
  let callbackUrl: string;
  let timeoutMs: number;
  let maxAttempts: number;

  const setCallbackUrl = (url: unknown) =>
    request(app.getHttpServer())
      .put('/v1/callback-url')
      .set('X-API-Key', ACME_KEY)
      .send({ url });

  // A message that reached FAILED through the worker's own code
  const failedMessage = async () => {
    const message = await seedMessage(prisma, 'Acme Bank');
    await outcomes.fail(
      { ...message, attempts: 1 } as ClaimedMessage,
      'HTTP 400 INVALID_DESTINATION',
    );
    return message;
  };

  const deliveryOf = (messageId: bigint) =>
    prisma.webhookDelivery.findUniqueOrThrow({ where: { messageId } });

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());

    // Not initialised, so no loops start; tests drive processNext()
    workerRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    outcomes = workerRef.get(OutcomeService);
    webhooks = workerRef.get(WebhookService);
    const config = workerRef.get<ConfigService<WorkerEnv, true>>(ConfigService);
    timeoutMs = config.get('WEBHOOK_TIMEOUT_MS', { infer: true });
    maxAttempts = config.get('WEBHOOK_MAX_ATTEMPTS', { infer: true });

    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        tenantServer.received.push(JSON.parse(body) as Record<string, unknown>);
        if (tenantServer.answer === 'error') res.writeHead(500).end();
        else if (tenantServer.answer === 'ok') res.writeHead(200).end();
        // slow: answers after the gateway has given up
        else setTimeout(() => res.writeHead(200).end(), timeoutMs + 500);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    callbackUrl = `http://localhost:${(server.address() as AddressInfo).port}/hook`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    // Closes the worker's Prisma and Redis clients
    await workerRef.close();
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenantServer.answer = 'ok';
    tenantServer.received = [];
  });

  describe('callback URL', () => {
    it('saves, checks and removes the URL', async () => {
      const saved = await setCallbackUrl('https://example.com/hook');
      expect(saved.status).toBe(200);
      expect(saved.body.data).toEqual({
        callbackUrl: 'https://example.com/hook',
      });

      expect((await setCallbackUrl('not a url')).status).toBe(400);
      expect((await setCallbackUrl('ftp://example.com')).status).toBe(400);
      expect((await setCallbackUrl(undefined)).status).toBe(400);

      const removed = await setCallbackUrl(null);
      expect(removed.status).toBe(200);
      expect(removed.body.data).toEqual({ callbackUrl: null });
    });
  });

  describe('outbox', () => {
    it('adds one row when a message fails, with the URL and payload', async () => {
      await setCallbackUrl(callbackUrl);

      const message = await failedMessage();

      const delivery = await deliveryOf(message.id);
      expect(delivery).toMatchObject({
        url: callbackUrl,
        status: 'PENDING',
        attempts: 0,
      });
      expect(delivery.payload).toEqual({
        message_id: message.uid,
        status: 'FAILED',
        client_ref: null,
        to: message.toNumber,
        segments: 1,
        price: 35,
        error: 'HTTP 400 INVALID_DESTINATION',
        completed_at: expect.stringMatching(/Z$/),
      });
    });

    it('adds one row for a DLR, and none for its duplicate', async () => {
      await setCallbackUrl(callbackUrl);
      const message = await seedMessage(prisma, 'Acme Bank');
      await outcomes.markSubmitted(
        { ...message, attempts: 1 } as ClaimedMessage,
        'c-1',
      );

      const body = JSON.stringify({
        carrier_id: 'c-1',
        status: 'DELIVRD',
        timestamp: new Date().toISOString(),
      });
      const signature = createHmac('sha256', process.env.DLR_SECRET ?? '')
        .update(body)
        .digest('hex');
      for (let i = 0; i < 2; i++) {
        await request(app.getHttpServer())
          .post('/carrier/dlr')
          .set('Content-Type', 'application/json')
          .set('X-Signature', signature)
          .send(body)
          .expect(200);
      }

      expect(await prisma.webhookDelivery.count()).toBe(1);
      expect((await deliveryOf(message.id)).payload).toMatchObject({
        status: 'DELIVERED',
      });
    });

    it('adds nothing when the tenant has no callback URL', async () => {
      await failedMessage();

      expect(await prisma.webhookDelivery.count()).toBe(0);
    });
  });

  describe('webhook loop', () => {
    it('POSTs the payload and marks it DELIVERED', async () => {
      await setCallbackUrl(callbackUrl);
      const message = await failedMessage();

      expect(await webhooks.processNext()).toBe(true);

      expect(tenantServer.received).toEqual([
        expect.objectContaining({ message_id: message.uid, status: 'FAILED' }),
      ]);
      expect(await deliveryOf(message.id)).toMatchObject({
        status: 'DELIVERED',
        attempts: 1,
        lastError: null,
      });
      expect(await webhooks.processNext()).toBe(false);
    });

    it('retries a down endpoint later', async () => {
      await setCallbackUrl(callbackUrl);
      const message = await failedMessage();
      tenantServer.answer = 'error';

      await webhooks.processNext();

      const delivery = await deliveryOf(message.id);
      expect(delivery).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        lastError: 'HTTP 500',
      });
      expect(delivery.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
      // Not due yet
      expect(await webhooks.processNext()).toBe(false);

      // Once due, the endpoint is back up
      await prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: { nextAttemptAt: new Date() },
      });
      tenantServer.answer = 'ok';
      await webhooks.processNext();
      expect(await deliveryOf(message.id)).toMatchObject({
        status: 'DELIVERED',
        attempts: 2,
      });
    });

    it('gives up waiting on a slow endpoint and retries', async () => {
      await setCallbackUrl(callbackUrl);
      const message = await failedMessage();
      tenantServer.answer = 'slow';

      const started = Date.now();
      await webhooks.processNext();

      expect(Date.now() - started).toBeLessThan(timeoutMs + 400);
      expect(await deliveryOf(message.id)).toMatchObject({
        status: 'PENDING',
        lastError: `timeout after ${timeoutMs} ms`,
      });
      // Let the slow answer finish before the next test
      await sleep(600);
    }, 15_000);

    it('marks it FAILED after the last attempt', async () => {
      await setCallbackUrl(callbackUrl);
      const message = await failedMessage();
      await prisma.webhookDelivery.update({
        where: { messageId: message.id },
        data: { attempts: maxAttempts - 1 },
      });
      tenantServer.answer = 'error';

      await webhooks.processNext();

      expect(await deliveryOf(message.id)).toMatchObject({
        status: 'FAILED',
        attempts: maxAttempts,
        lastError: 'HTTP 500',
      });
    });
  });
});
