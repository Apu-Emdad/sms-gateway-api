# SMS Gateway (NestJS)

A small SMS gateway. Tenants send SMS through an API; the gateway charges a prepaid balance, queues each message, submits it to a rate-limited carrier with retries, and tracks delivery receipts (DLRs) until each message reaches a final state.

This is the NestJS version of the project. It follows the structure of [nestjs-starter-pack](https://github.com/Apu-Emdad/nestjs-starter-pack). Work is tracked as issues on the [project board](https://github.com/users/Apu-Emdad/projects/6).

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

## Authentication

Every route needs a tenant API key in the `X-API-Key` header, except `/health` and the carrier's `/carrier/dlr`, which is signed instead (see below). The gateway stores only the SHA-256 hash of each key. A missing or unknown key returns `401`. A tenant only ever sees its own data; another tenant's message returns `404`.

```bash
curl -H "X-API-Key: acme-test-key-0001" http://localhost:5000/v1/balance
```

## Sending SMS

`POST /v1/messages` sends one message and `POST /v1/messages/batch` sends up to 1,000. Both return `202` with status `ACCEPTED` right away; a worker submits the message to the carrier in the background.

```bash
curl -X POST http://localhost:5000/v1/messages \
  -H "X-API-Key: acme-test-key-0001" \
  -H "Idempotency-Key: otp-123" \
  -H "Content-Type: application/json" \
  -d '{"to": "+8801711000001", "from": "ACME", "text": "Your OTP is 123456"}'
```

- **Validation:** `to` must be E.164 (`+` and digits, nothing guessed), `from` is 1 to 11 letters or digits, `text` is 1 to 1,600 characters. A destination with no price is rejected. In a batch, one bad item rejects the whole batch, and the errors name each item (`messages.3.to ...`).
- **Billing:** the price is charged when the message is accepted, in the same transaction that saves it. A conditional update (`balance >= price`) means the balance never goes below zero, even with many sends at once. Too little balance returns `402`.
- **Idempotency:** with an `Idempotency-Key`, the same key and body return the first response and create nothing new; the same key with another body returns `422`. A failed request saves nothing, so the key can be retried.

## How a message is sent

A separate worker process (`apps/worker`) takes messages from the `messages` table and submits them to the carrier.

- **Claim:** each of the `WORKER_CONCURRENCY` slots claims the oldest due message with `FOR UPDATE SKIP LOCKED`, so slots and workers never take the same row. A claim sets a lease (`locked_until`, `WORKER_LEASE_MS`); if a worker crashes, the message is claimed again when the lease runs out.
- **Tenants take turns:** each claim starts with the tenant after the one served last, so one tenant's large batch never blocks another tenant's OTP.
- **Rate limit:** submits are spaced evenly (one every 20 ms at `WORKER_RATE_LIMIT_PER_SECOND=50`) by a Lua script on one Redis key, shared by every worker.
- **Outcome:**
  - `200` with a `carrier_id`: `SUBMITTED`, then a DLR finishes it.
  - `429`, `5xx`, a timeout or a network error: `QUEUED` again after a backoff of 1, 2, 4 … up to 30 s; after `WORKER_MAX_ATTEMPTS` it is `FAILED`.
  - Any other `4xx`: `FAILED` at once.
  - `FAILED` refunds the price in the same transaction.
- **Same id on every attempt:** the submit uses the message `uid` as `message_id`, so a retry after a timeout gets the same `carrier_id` back instead of a second SMS.
- **Wake-ups:** the send API publishes on Redis when it accepts messages, so idle slots start at once. Without Redis, slot 0 still polls every `WORKER_POLL_MS`.

Run more workers with `docker compose up --scale worker=2`.

## Reading messages

All reads show only the calling tenant's data.

| Route                    | Returns                                                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/messages`       | Messages, newest first. Filters: `status`, `from` / `to` (created time), `client_ref`. Paging: `page`, `limit` (max 100)                              |
| `GET /v1/messages/{uid}` | One message with its event history. Another tenant's message returns `404`, the same as an unknown id                                                 |
| `GET /v1/balance`        | Balance, opening balance, callback URL and a count of messages in each status                                                                         |
| `GET /v1/stream`         | Live status changes as Server-Sent Events: `ready` once listening, then `status` events (`uid`, `to`, `text`, `status`, `at`) and a `ping` every 25 s |

Every status change (send API, worker, DLR) is published on the Redis channel `message-status` after its transaction commits. The API keeps one Redis subscriber and sends each change only to the owning tenant's open streams. The stream needs `X-API-Key` like every route, so a browser reads it with `fetch` (`EventSource` cannot send headers).

```bash
curl -N -H "X-API-Key: acme-test-key-0001" http://localhost:5000/v1/stream
```

## Delivery receipts

The carrier sends a delivery receipt (DLR) to `POST /carrier/dlr` with the final result: `DELIVRD`, `UNDELIV` or `EXPIRED`. The message becomes `DELIVERED`, `UNDELIVERED` or `EXPIRED`.

- **Signature:** `X-Signature` must be the hex HMAC-SHA256 of the raw body with `DLR_SECRET`. A missing or wrong signature returns `401` and changes nothing.
- **Forward only:** only a `SUBMITTED` message moves. A duplicate or later DLR for a message that already has a final status does nothing.
- **Early DLR:** a DLR can arrive before the carrier's submit response, when no message has its `carrier_id` yet. It is kept in `pending_dlrs` and applied by the worker when it saves the `carrier_id`. Both take a Postgres advisory lock on the `carrier_id`, so the DLR is never lost between them.
- **No refund:** `UNDELIVERED` and `EXPIRED` stay charged, since the carrier took the message.

## Webhooks

A tenant can set a callback URL. When one of its messages reaches a final status (`DELIVERED`, `UNDELIVERED`, `EXPIRED` or `FAILED`), the gateway POSTs it there:

```json
{
  "message_id": "briqCtDAb2",
  "status": "DELIVERED",
  "client_ref": "order-1001",
  "to": "+8801711000001",
  "segments": 1,
  "price": 35,
  "error": null,
  "completed_at": "2026-12-03T10:00:00.000Z"
}
```

```bash
curl -X PUT http://localhost:5000/v1/callback-url \
  -H "X-API-Key: acme-test-key-0001" \
  -H "Content-Type: application/json" \
  -d '{"url": "http://mock-carrier:5002/tenant-webhook"}'
```

- **Outbox:** the webhook is saved in `webhook_deliveries` in the same transaction as the final status, so it cannot be lost. One per message at most. `{"url": null}` turns webhooks off.
- **Sending:** the worker's webhook loop has its own `WEBHOOK_CONCURRENCY` slots, apart from the submit slots, so a slow or broken tenant endpoint never slows down sending. Tenants take turns, so one tenant's backlog does not delay another's.
- **Retries:** a `2xx` within `WEBHOOK_TIMEOUT_MS` is delivered. Anything else is retried with a backoff of 1, 2, 4 … up to 300 s; after `WEBHOOK_MAX_ATTEMPTS` the webhook is `FAILED`.
- **Demo endpoint:** the mock carrier has `POST /tenant-webhook`, which logs each webhook and answers `503` to about 1 in 5, so the retries show in the worker log.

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

More detail is in [docs/local-setup.md](docs/local-setup.md).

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

It writes real messages to the database in `DATABASE_URL`. Start the stack, then run it from the host:

```bash
docker compose up --build -d --wait
```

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

- **Postgres is the queue.** The `messages` table is the queue, so a message and its charge are saved in one transaction and nothing can be queued but not saved. A broker would scale further but needs an outbox to stay consistent. See [DESIGN.md](docs/DESIGN.md).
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
- **Scale past one table.** Partition `messages` by time and archive final ones, so the queue stays small. See [DESIGN.md](docs/DESIGN.md) for what breaks at 1,000 msg/s.

## Project structure

A Nest monorepo: three apps share two libraries, imported as `@app/common/...` and `@app/infra/...`.

```
apps/
  api/src/            the HTTP API
    modules/
      dlr/            carrier delivery receipts (POST /carrier/dlr)
      health/         health check (GET /health)
      messages/       send API (validation, billing, idempotency) and message reads
      stream/         live status changes (GET /v1/stream, Server-Sent Events)
      tenants/        balance and counts (GET /v1/balance), callback URL
    swagger/          Swagger UI tweaks
  worker/src/         submits queued messages to the carrier and sends webhooks (no HTTP)
  mock-carrier/src/   mock mobile operator
libs/
  common/             API key guard, decorators, error filter and logger, pipes, Result interface
    config/           environment validation
    utils/sms/        encoding, segment count, E.164 check and price (pure functions)
  infra/
    generated/        Prisma client (generated, not committed)
    prisma/           Prisma client as a Nest service
    redis/            Redis client, pub/sub channels and the status publisher
prisma/
  schema.prisma database schema
  migrations/   SQL migrations
  seed.ts       seed data
test/           end-to-end and integration tests
```

## Documentation

- [Local setup](docs/local-setup.md): running the project, services, ports, the mock carrier and the worker
- [Database schema](docs/schema.md): tables and conventions
- [Design](docs/DESIGN.md): crash recovery, delivery guarantees, fairness and scaling limits

## License

[MIT](LICENSE) © Emdadul Haque Apu
