import { createHash } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../../apps/api/src/app.module.js';
import { configureApp } from '../../apps/api/src/app.setup.js';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';

export const ACME_KEY = 'acme-test-key-0001';
export const SHOPFAST_KEY = 'shopfast-test-key-0001';

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

// Boots the whole app on a random port, with the real database
export async function createTestApp() {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    rawBody: true,
  });
  configureApp(app);
  // Listening first lets many requests run at the same time in one test
  await app.listen(0);
  return { app, prisma: app.get(PrismaService) };
}

/**
 * Empties every table, then adds the two tenants and the price table.
 * Refuses to run unless the database name ends in "_test".
 */
export async function resetDatabase(
  prisma: PrismaService,
  balances: { acme?: number; shopFast?: number } = {},
) {
  const [{ name }] = await prisma.$queryRaw<
    { name: string }[]
  >`SELECT current_database() AS name`;
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to empty "${name}": not a test database`);
  }

  await prisma.$executeRawUnsafe(`
    TRUNCATE tenants, prices, messages, message_events, ledger_entries,
      idempotency_keys, pending_dlrs, webhook_deliveries RESTART IDENTITY CASCADE`);

  const acme = balances.acme ?? 100_000_000;
  const shopFast = balances.shopFast ?? 100_000_000;
  await prisma.tenant.createMany({
    data: [
      {
        name: 'Acme Bank',
        apiKeyHash: sha256(ACME_KEY),
        openingBalance: acme,
        balance: acme,
      },
      {
        name: 'ShopFast',
        apiKeyHash: sha256(SHOPFAST_KEY),
        openingBalance: shopFast,
        balance: shopFast,
      },
    ],
  });
  await prisma.price.createMany({
    data: [
      { prefix: '880', country: 'Bangladesh', pricePerSegment: 35 },
      { prefix: '971', country: 'United Arab Emirates', pricePerSegment: 120 },
    ],
  });
}

/**
 * Balance and ledger of one tenant, for the billing rule
 * balance = opening_balance - SUM(ledger amounts).
 */
export async function billingOf(prisma: PrismaService, name: string) {
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { name } });
  const ledger = await prisma.ledgerEntry.aggregate({
    where: { tenantId: tenant.id },
    _sum: { amount: true },
    _count: true,
  });
  return {
    balance: tenant.balance,
    openingBalance: tenant.openingBalance,
    ledgerSum: ledger._sum.amount ?? 0,
    ledgerCount: ledger._count,
  };
}

/**
 * An ACCEPTED message as the send API would leave it: charged, with its ledger
 * CHARGE row, so the billing rule still holds. Returns the message row.
 */
export async function seedMessage(
  prisma: PrismaService,
  tenantName: string,
  data: { attempts?: number; lockedUntil?: Date | null } = {},
) {
  const tenant = await prisma.tenant.findUniqueOrThrow({
    where: { name: tenantName },
  });
  return prisma.$transaction(async (tx) => {
    await tx.tenant.update({
      where: { id: tenant.id },
      data: { balance: { decrement: 35 } },
    });
    const message = await tx.message.create({
      data: {
        tenantId: tenant.id,
        toNumber: '+8801711000001',
        sender: 'TEST',
        text: 'Hello',
        encoding: 'GSM7',
        segments: 1,
        price: 35,
        attempts: data.attempts ?? 0,
        lockedUntil: data.lockedUntil ?? null,
      },
    });
    await tx.ledgerEntry.create({
      data: {
        tenantId: tenant.id,
        messageId: message.id,
        type: 'CHARGE',
        amount: 35,
      },
    });
    return message;
  });
}
