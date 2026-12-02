import { createHash } from 'node:crypto';
import { Test, TestingModule } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from './../src/app.module.js';
import { configureApp } from './../src/app.setup.js';
import { PrismaService } from './../src/infra/prisma/prisma.service.js';

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

// Same keys as prisma/seed.ts; the database is faked, so no seed is needed.
const tenants = [
  {
    apiKey: 'acme-test-key-0001',
    uid: 'tenant-acme',
    name: 'Acme Bank',
    balance: 100_000_000,
  },
  {
    apiKey: 'shopfast-test-key-0001',
    uid: 'tenant-shopfast',
    name: 'ShopFast',
    balance: 100_000_000,
  },
].map(({ apiKey, ...tenant }, index) => ({
  ...tenant,
  id: BigInt(index + 1),
  apiKeyHash: sha256(apiKey),
  openingBalance: tenant.balance,
  callbackUrl: null,
  createdAt: new Date(),
  updatedAt: new Date(),
}));

// Only what ApiKeyGuard calls: find a tenant by its key hash.
const fakePrisma = {
  tenant: {
    findUnique: ({ where }: { where: { apiKeyHash: string } }) =>
      Promise.resolve(
        tenants.find((tenant) => tenant.apiKeyHash === where.apiKeyHash) ??
          null,
      ),
  },
};

describe('API key guard (e2e)', () => {
  let app: NestExpressApplication;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(fakePrisma)
      .compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 401 without an API key', () => {
    return request(app.getHttpServer())
      .get('/tenants/me')
      .expect(401)
      .expect((res) => expect(res.body.message).toBe('Missing API key'));
  });

  it('returns 401 with a wrong API key', () => {
    return request(app.getHttpServer())
      .get('/tenants/me')
      .set('X-API-Key', 'not-a-real-key')
      .expect(401)
      .expect((res) => expect(res.body.message).toBe('Invalid API key'));
  });

  it("returns each tenant's own account for its key", async () => {
    const acme = await request(app.getHttpServer())
      .get('/tenants/me')
      .set('X-API-Key', 'acme-test-key-0001')
      .expect(200);
    expect(acme.body.data).toEqual({
      uid: 'tenant-acme',
      name: 'Acme Bank',
      balance: 100_000_000,
      openingBalance: 100_000_000,
      callbackUrl: null,
    });

    const shopFast = await request(app.getHttpServer())
      .get('/tenants/me')
      .set('X-API-Key', 'shopfast-test-key-0001')
      .expect(200);
    expect(shopFast.body.data.name).toBe('ShopFast');
  });

  it('lets public routes through without a key', () => {
    return request(app.getHttpServer()).get('/health').expect(200);
  });
});
