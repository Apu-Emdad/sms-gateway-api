/**
 * Load test
 *
 * Sends 10,000 ShopFast messages in batches and one Acme OTP per second while
 * ShopFast's backlog drains, waits until every message of the run is final, then
 * prints timing, final states and a billing check per tenant.
 *
 * Messages go through the API over HTTP. Waiting and the report read Postgres
 * directly with read-only queries. Needs the API, worker and mock carrier running.
 * Run it with `yarn load-test`. Exits with 1 if the billing check fails or the run
 * times out.
 */
import 'dotenv/config';
import axios from 'axios';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../libs/infra/generated/prisma/client.js';
import type { MessageStatus } from '../libs/infra/generated/prisma/enums.js';

const API_URL =
  process.env.LOAD_TEST_API_URL ?? `http://localhost:${process.env.PORT}`;
const BULK_COUNT = Number(process.env.LOAD_TEST_BULK_COUNT ?? 10_000);
const BATCH_SIZE = 1000;
const OTP_INTERVAL_MS = 1000;
const POLL_MS = 2000;
const TIMEOUT_MS = Number(process.env.LOAD_TEST_TIMEOUT_MS ?? 15 * 60_000);

// The seed's test tenants and keys
const ACME = { name: 'Acme Bank', apiKey: 'acme-test-key-0001' };
const SHOPFAST = { name: 'ShopFast', apiKey: 'shopfast-test-key-0001' };

const FINAL: MessageStatus[] = [
  'DELIVERED',
  'UNDELIVERED',
  'EXPIRED',
  'FAILED',
];
const BACKLOG: MessageStatus[] = ['ACCEPTED', 'QUEUED'];

const prisma = new PrismaClient({
  adapter: new PrismaPg(process.env.DATABASE_URL ?? ''),
});

const api = axios.create({ baseURL: API_URL, validateStatus: () => true });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Nearest-rank percentile of a list sorted ascending
const percentile = (sorted: number[], p: number) =>
  sorted.length === 0
    ? 0
    : sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];

async function post(apiKey: string, path: string, body: unknown) {
  const res = await api.post(path, body, { headers: { 'X-API-Key': apiKey } });
  if (res.status !== 202) {
    throw new Error(
      `POST ${path} → ${res.status}: ${JSON.stringify(res.data)}`,
    );
  }
}

async function findTenant(name: string) {
  const tenant = await prisma.tenant.findUnique({ where: { name } });
  if (!tenant) throw new Error(`Tenant "${name}" not found; run yarn db:seed`);
  return tenant;
}

async function main() {
  const acme = await findTenant(ACME.name);
  const shopfast = await findTenant(SHOPFAST.name);

  // Every message created after this id belongs to the run
  const { _max } = await prisma.message.aggregate({ _max: { id: true } });
  const afterId = _max.id ?? 0n;
  const runWhere = { id: { gt: afterId } };

  const startedAt = Date.now();
  console.log(
    `Sending ${BULK_COUNT} ShopFast messages and Acme OTPs to ${API_URL}`,
  );

  // 1. one Acme OTP per second until ShopFast's backlog is drained
  let otpCount = 0;
  let otpError: unknown;
  let sendingOtps = true;
  const otpRequests: Promise<unknown>[] = [];
  const otpLoop = (async () => {
    while (sendingOtps) {
      const code = String(otpCount).padStart(6, '0');
      const request = post(ACME.apiKey, '/v1/messages', {
        to: '+8801811000001',
        from: 'ACME',
        text: `Your OTP is ${code}`,
        client_ref: `load-otp-${otpCount}`,
      }).catch((error: unknown) => (otpError ??= error));
      otpRequests.push(request);
      otpCount++;
      await sleep(OTP_INTERVAL_MS);
    }
    // The last OTPs must exist before "all final" is checked
    await Promise.all(otpRequests);
  })();

  // 2. ShopFast bulk, one batch after another
  for (let start = 0; start < BULK_COUNT; start += BATCH_SIZE) {
    const size = Math.min(BATCH_SIZE, BULK_COUNT - start);
    const messages = Array.from({ length: size }, (_, i) => {
      const n = start + i;
      return {
        to: `+88017${String(n).padStart(8, '0')}`,
        from: 'ShopFast',
        text: `Your order #${n} has shipped. Thanks for shopping with ShopFast!`,
        client_ref: `load-bulk-${n}`,
      };
    });
    await post(SHOPFAST.apiKey, '/v1/messages/batch', { messages });
  }
  console.log(`Accepted ${BULK_COUNT} ShopFast messages`);

  // 3. wait until every message of the run is final
  let timedOut = false;
  for (;;) {
    if (otpError) throw otpError;

    const groups = await prisma.message.groupBy({
      by: ['tenantId', 'status'],
      where: runWhere,
      _count: { _all: true },
    });
    const count = (tenantId: bigint | null, statuses: MessageStatus[]) =>
      groups
        .filter(
          (g) =>
            (tenantId === null || g.tenantId === tenantId) &&
            statuses.includes(g.status),
        )
        .reduce((sum, g) => sum + g._count._all, 0);

    if (sendingOtps && count(shopfast.id, BACKLOG) === 0) {
      sendingOtps = false;
      await otpLoop;
      console.log(`ShopFast backlog drained; sent ${otpCount} OTPs`);
      continue;
    }

    const total = count(null, [...BACKLOG, 'SUBMITTED', ...FINAL]);
    const done = count(null, FINAL);
    const elapsed = Math.round((Date.now() - startedAt) / 1000);
    console.log(`${elapsed}s: ${done}/${total} final`);

    if (!sendingOtps && done === total) break;
    if (Date.now() - startedAt > TIMEOUT_MS) {
      timedOut = true;
      sendingOtps = false;
      await otpLoop;
      break;
    }
    await sleep(POLL_MS);
  }
  const totalMs = Date.now() - startedAt;

  // 4. report
  const runMessages = await prisma.message.findMany({
    where: runWhere,
    select: {
      tenantId: true,
      status: true,
      price: true,
      createdAt: true,
      submittedAt: true,
    },
  });

  const submitted = runMessages.filter((m) => m.submittedAt);
  const lastSubmit = submitted.reduce(
    (max, m) => Math.max(max, m.submittedAt!.getTime()),
    startedAt,
  );
  const submitRate =
    lastSubmit > startedAt
      ? submitted.length / ((lastSubmit - startedAt) / 1000)
      : 0;

  const otpLatencies = runMessages
    .filter((m) => m.tenantId === acme.id && m.submittedAt)
    .map((m) => m.submittedAt!.getTime() - m.createdAt.getTime())
    .sort((a, b) => a - b);

  const states = Object.fromEntries(
    [...BACKLOG, 'SUBMITTED', ...FINAL].map((s) => [
      s,
      runMessages.filter((m) => m.status === s).length,
    ]),
  );

  console.log('\n=== Load test report ===');
  console.log(`Total time:          ${(totalMs / 1000).toFixed(1)}s`);
  console.log(`Messages:            ${runMessages.length}`);
  console.log(`Average submit rate: ${submitRate.toFixed(1)} msg/s`);
  console.log(
    `OTP accept→SUBMITTED: p50 ${percentile(otpLatencies, 50)}ms, p95 ${percentile(otpLatencies, 95)}ms (${otpLatencies.length} OTPs)`,
  );
  console.log('Final states:');
  for (const [state, n] of Object.entries(states)) {
    if (n > 0) console.log(`  ${state.padEnd(12)} ${n}`);
  }

  // 5. billing check per tenant
  console.log('Billing check:');
  let billingOk = true;
  for (const tenant of [acme, shopfast]) {
    const fresh = await prisma.tenant.findUniqueOrThrow({
      where: { id: tenant.id },
    });
    const ledger = await prisma.ledgerEntry.aggregate({
      where: { tenantId: tenant.id },
      _sum: { amount: true },
    });
    const ledgerSum = ledger._sum.amount ?? 0;

    const mine = runMessages.filter((m) => m.tenantId === tenant.id);
    const failed = mine.filter((m) => m.status === 'FAILED');
    const runLedger = await prisma.ledgerEntry.groupBy({
      by: ['type'],
      where: { tenantId: tenant.id, messageId: runWhere.id },
      _count: { _all: true },
      _sum: { amount: true },
    });
    const charges = runLedger.find((g) => g.type === 'CHARGE');
    const refunds = runLedger.find((g) => g.type === 'REFUND');

    const expectedSpend =
      mine.reduce((sum, m) => sum + m.price, 0) -
      failed.reduce((sum, m) => sum + m.price, 0);
    const actualSpend = tenant.balance - fresh.balance;

    const checks = [
      {
        name: 'balance = opening - ledger',
        ok: fresh.balance === fresh.openingBalance - ledgerSum,
        detail: `${fresh.balance} vs ${fresh.openingBalance} - ${ledgerSum}`,
      },
      {
        name: 'one charge per message',
        ok: (charges?._count._all ?? 0) === mine.length,
        detail: `${charges?._count._all ?? 0} charges, ${mine.length} messages`,
      },
      {
        name: 'one refund per FAILED',
        ok: (refunds?._count._all ?? 0) === failed.length,
        detail: `${refunds?._count._all ?? 0} refunds, ${failed.length} failed`,
      },
      {
        name: 'balance drop = charged - refunded',
        ok: actualSpend === expectedSpend,
        detail: `${actualSpend} vs ${expectedSpend}`,
      },
    ];

    for (const check of checks) {
      billingOk &&= check.ok;
      console.log(
        `  ${tenant.name.padEnd(10)} ${check.ok ? 'PASS' : 'FAIL'}  ${check.name} (${check.detail})`,
      );
    }
  }

  if (timedOut) {
    console.log(
      `\nTimed out after ${TIMEOUT_MS / 1000}s; some messages are not final`,
    );
  }
  console.log(`\nResult: ${billingOk && !timedOut ? 'PASS' : 'FAIL'}`);
  if (!billingOk || timedOut) process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    // Ends the OTP timer too if the run stopped on an error
    process.exit();
  });
