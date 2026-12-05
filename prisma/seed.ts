/**
 * Seed script
 *
 * Creates the two tenants with their API keys and opening balances, and the price table.
 * Safe to run again: existing rows are left as they are, so balances are never reset.
 * Run it with `yarn db:seed`.
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../libs/infra/generated/prisma/client.js';

/**
 * Local test keys, also listed in the README.
 * Only their SHA-256 hash is stored, the same way the API key guard looks them up.
 */
const TENANTS = [
  {
    name: 'Acme Bank',
    apiKey: 'acme-test-key-0001',
    // 1,000,000.00 in minor units
    openingBalance: 100_000_000,
  },
  {
    name: 'ShopFast',
    apiKey: 'shopfast-test-key-0001',
    openingBalance: 100_000_000,
  },
];

// Price per SMS segment in minor units, by destination country prefix
const PRICES = [
  { prefix: '880', country: 'Bangladesh', pricePerSegment: 35 },
  { prefix: '971', country: 'United Arab Emirates', pricePerSegment: 120 },
];

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg(process.env.DATABASE_URL ?? ''),
  });

  try {
    // 1. creating the tenants
    for (const tenant of TENANTS) {
      await prisma.tenant.upsert({
        where: { name: tenant.name },
        update: {},
        create: {
          name: tenant.name,
          apiKeyHash: sha256(tenant.apiKey),
          openingBalance: tenant.openingBalance,
          balance: tenant.openingBalance,
        },
      });
    }

    // 2. creating the price table
    for (const price of PRICES) {
      await prisma.price.upsert({
        where: { prefix: price.prefix },
        update: {},
        create: price,
      });
    }

    console.log(`Seeded ${TENANTS.length} tenants and ${PRICES.length} prices`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
