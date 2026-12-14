import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaService } from '@app/infra/prisma/prisma.service.js';
import {
  ACME_KEY,
  createTestApp,
  resetDatabase,
  SHOPFAST_KEY,
} from './int/test-app.js';

const OTP = { to: '+8801711000001', from: 'ACME', text: 'Your OTP is 123456' };

describe('Read APIs (integration)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  const send = (apiKey: string, body: object) =>
    request(app.getHttpServer())
      .post('/v1/messages')
      .set('X-API-Key', apiKey)
      .send(body);

  const get = (apiKey: string, path: string) =>
    request(app.getHttpServer()).get(path).set('X-API-Key', apiKey);

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  it("returns 404 for another tenant's message", async () => {
    const acmeMessage = await send(ACME_KEY, OTP);

    const res = await get(
      SHOPFAST_KEY,
      `/v1/messages/${acmeMessage.body.data.uid}`,
    );

    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Message not found');
    // same answer as for an id that does not exist at all
    expect((await get(SHOPFAST_KEY, '/v1/messages/no-such-id')).status).toBe(
      404,
    );
  });
});
