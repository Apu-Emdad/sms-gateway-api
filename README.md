# SMS Gateway (NestJS)

A small SMS gateway. Tenants send SMS through an API; the gateway charges a prepaid balance, queues each message, submits it to a rate-limited carrier with retries, and tracks delivery receipts (DLRs) until each message reaches a final state.

## Tech stack

| Area                        | Tools                            |
| --------------------------- | -------------------------------- |
| Runtime                     | Node.js 24, TypeScript           |
| Framework                   | NestJS 12                        |
| Database                    | PostgreSQL 18, Prisma 7          |
| Queue                       | PostgreSQL (`messages` table)    |
| Rate limit and live updates | Redis 8                          |
| Testing                     | Vitest, Supertest                |
| Tooling                     | Yarn 4, oxlint, Prettier, Docker |

## Quick start

You only need [Docker](https://docs.docker.com/get-docker/).

```bash
cp .env.example .env
docker compose up --build
```

|                    | URL                            |
| ------------------ | ------------------------------ |
| API                | `http://localhost:5000`        |
| API docs (Swagger) | `http://localhost:5000/docs`   |
| Health check       | `http://localhost:5000/health` |
| Mock carrier       | `http://localhost:5002`        |
| PostgreSQL         | `localhost:5433`               |
| Redis              | `localhost:6381`               |

The ports can be changed in `.env` (`PORT`, `CARRIER_PORT`, `POSTGRES_PORT`, `REDIS_PORT`).

## Seed data

`yarn db:seed` (also run by `docker compose up`) creates two tenants and the price table. These API keys are for local testing only; send one in the `X-API-Key` header, or paste it into Swagger's **Authorize**.

| Tenant    | API key                  | Opening balance |
| --------- | ------------------------ | --------------- |
| Acme Bank | `acme-test-key-0001`     | 1,000,000.00    |
| ShopFast  | `shopfast-test-key-0001` | 1,000,000.00    |

| Prefix | Country              | Price per segment |
| ------ | -------------------- | ----------------- |
| `+880` | Bangladesh           | 0.35              |
| `+971` | United Arab Emirates | 1.20              |

## Development

```bash
nvm use
corepack enable
yarn install
cp .env.example .env
docker compose up -d --wait postgres redis
yarn migrate:deploy
yarn db:seed
yarn dev
```

To change the database, edit `prisma/schema.prisma`, then create a migration, review its SQL and apply it:

```bash
yarn migrate:dev --create-only --name <name>
yarn migrate:dev
```

## Scripts

| Command               | What it does                                                          |
| --------------------- | --------------------------------------------------------------------- |
| `yarn dev`            | Start the API in watch mode                                           |
| `yarn carrier:dev`    | Start the mock carrier in watch mode                                  |
| `yarn worker:dev`     | Start the worker in watch mode                                        |
| `yarn build`          | Generate the Prisma client and compile the three apps to `dist/apps/` |
| `yarn lint`           | Run oxlint                                                            |
| `yarn typecheck`      | Type-check the whole project                                          |
| `yarn test`           | Run unit tests                                                        |
| `yarn test:e2e`       | Run end-to-end tests                                                  |
| `yarn test:int`       | Run integration tests against the test database                       |
| `yarn migrate:dev`    | Create and apply a migration after changing the schema                |
| `yarn migrate:deploy` | Apply pending migrations                                              |
| `yarn db:seed`        | Create the seed data                                                  |
| `yarn load-test`      | Run the load test and print its report                                |

## Tests

| Kind        | Command         | Needs                                     |
| ----------- | --------------- | ----------------------------------------- |
| Unit        | `yarn test`     | nothing                                   |
| End-to-end  | `yarn test:e2e` | nothing (the database is faked)           |
| Integration | `yarn test:int` | the `sms_gateway_test` database, migrated |

The integration tests run the whole app against a real Postgres database and empty its tables, so they use a separate database (`TEST_DATABASE_URL`) and refuse to run on one whose name does not end in `_test`. Create and migrate it once:

```bash
docker exec sms-gateway-nest-postgres createdb -U admin sms_gateway_test
```

```bash
DATABASE_URL=postgresql://admin:admin@localhost:5433/sms_gateway_test yarn migrate:deploy
```

Run the migrate command again after a new migration. CI runs all three kinds, with its own throwaway Postgres.

## Load test

[load-test/run.ts](load-test/run.ts) sends 10,000 ShopFast messages in batches of 1,000 and one Acme OTP per second until ShopFast's backlog is drained. When every message of the run is final, it prints:

- total time and the average submit rate
- OTP time from accepted to `SUBMITTED`, p50 and p95
- the count per final state
- a billing check per tenant: balance = opening balance - ledger, one charge per message, one refund per `FAILED` message

It writes real messages to the database in `DATABASE_URL`. With the stack running, run it from the host:

```bash
yarn load-test
```

It exits with 1 if the billing check fails or the run is not final within 15 minutes. `LOAD_TEST_BULK_COUNT`, `LOAD_TEST_TIMEOUT_MS` and `LOAD_TEST_API_URL` change the defaults.

### Results

One run on a local machine (dev mode, one worker, default `.env`):

```
=== Load test report ===
Total time:          240.4s
Messages:            10234
Average submit rate: 43.4 msg/s
OTP accept→SUBMITTED: p50 369ms, p95 714ms (233 OTPs)
Final states:
  DELIVERED    9119
  UNDELIVERED  681
  EXPIRED      327
  FAILED       107
Billing check:
  Acme Bank  PASS  balance = opening - ledger (99919500 vs 100000000 - 80500)
  Acme Bank  PASS  one charge per message (234 charges, 234 messages)
  Acme Bank  PASS  one refund per FAILED (1 refunds, 1 failed)
  Acme Bank  PASS  balance drop = charged - refunded (8155 vs 8155)
  ShopFast   PASS  balance = opening - ledger (99653485 vs 100000000 - 346515)
  ShopFast   PASS  one charge per message (10000 charges, 10000 messages)
  ShopFast   PASS  one refund per FAILED (106 refunds, 106 failed)
  ShopFast   PASS  balance drop = charged - refunded (346290 vs 346290)

Result: PASS
```

- **Fairness:** Acme's OTPs reached the carrier in under 1 s (p95 714 ms) while 10,000 ShopFast messages were queued.
- **Final states** match the mock carrier's settings: about 7% `UNDELIVERED`, 3% `EXPIRED`, 1% `FAILED`.
- **Submit rate:** 43.4 counts only messages that ended `SUBMITTED`, over the time up to the last submit. Failed attempts (503, 429, timeout) also use rate-limit slots, and the last submits are retries after backoffs of up to 30 s, so the figure is below the 50/s limit.
- **Acme balance** includes messages from earlier manual tests; the per-message checks cover this run only.

## Assumptions and trade-offs

- **Postgres is the queue.** The `messages` table is the queue, so a message and its charge are saved in one transaction and nothing can be queued but not saved. A broker would scale further but needs an outbox to stay consistent. See [DESIGN.md](DESIGN.md).
- **Charge on accept.** The price is taken when the message is accepted, so the balance can never go below zero. `FAILED` (the carrier never took it) is refunded; `UNDELIVERED` and `EXPIRED` are not, since the carrier took the message.
- **Money in minor units.** Prices and balances are whole numbers (1 = 0.01), so no rounding errors.
- **E.164 only.** Numbers must start with `+` and the country code. Nothing is guessed from a local format.
- **Fixed price table.** One price per segment per country prefix, from the seed. Longest prefix wins.
- **The carrier deduplicates by `message_id`.** A resubmit after a crash or timeout relies on this to avoid a second SMS. The mock carrier does it in memory.
- **Webhooks are at least once.** A tenant may get the same webhook twice and should deduplicate by `message_id`.
- **The live stream is best effort.** Missed events are not replayed; `GET /v1/messages` shows the current state.
- **API keys are test keys.** They are created by the seed; there is no API to create tenants or rotate keys.

## What to improve

- **Sign webhooks** with a per-tenant secret, the same way DLRs are signed.
- **Expire stuck messages.** A `SUBMITTED` message whose DLR never comes stays `SUBMITTED`; a sweep could mark it `EXPIRED` after a set time.
- **Clean up old rows.** Idempotency keys and unmatched `pending_dlrs` are never deleted.
- **Count attempts on submit, not on claim.** A claim adds an attempt even when the submit never happens (for example Redis is down), so such a message can run out of attempts early.
- **Fairer turns.** Weight turns by segments, and give OTPs a priority lane.
- **Metrics and tracing.** Queue depth, submit latency and DLR delay as Prometheus metrics.
- **Scale past one table.** Partition `messages` by time and archive final ones, so the queue stays small. See [DESIGN.md](DESIGN.md) for what breaks at 1,000 msg/s.

## Documentation

- [Documentation](docs/documentation.md): how the gateway works, the API and the code layout
- [Database schema](docs/schema.md): tables and conventions
- [Design](DESIGN.md): crash recovery, delivery guarantees, fairness and scaling limits

## License

[MIT](LICENSE) © Emdadul Haque Apu
