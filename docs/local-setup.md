# Local Setup

## Requirements

- Node 24 (`nvm use` reads `.nvmrc`)
- Corepack enabled (`corepack enable`), which provides Yarn 4
- Docker with Compose

## Run with Docker

Only Docker is needed:

```bash
cp .env.example .env
docker compose up --build
```

This builds the API image and starts PostgreSQL, Redis, a one-off `migrate` job and the API. `migrate` applies the migrations and runs the seed, then exits; the API starts after it succeeds. The API listens on `PORT` from `.env`, with the Swagger docs at `/docs`. Press Ctrl+C to stop everything.

Inside Docker the API reaches PostgreSQL and Redis by service name (`postgres:5432`, `redis:6379`), so `docker-compose.yml` overrides `DATABASE_URL`, `REDIS_HOST` and `REDIS_PORT` from `.env` for the API and `migrate`.

## Run for development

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

`yarn migrate:deploy` (`prisma migrate deploy`) applies the migrations in `prisma/migrations`. After changing `prisma/schema.prisma`, create a migration with `yarn migrate:dev --create-only --name <name>`, review the SQL, then apply it with `yarn migrate:dev`. `yarn dev`, `yarn build` and `yarn test:e2e` generate the Prisma client into `libs/infra/generated/prisma` first; run `yarn prisma:generate` to do it on its own.

Data is kept in named volumes, so it survives `docker compose down`; `docker compose down -v` deletes it.

The app validates `.env` on startup and exits with a list of the missing or invalid variables.

## Services

| Service                       | Host port               | Container                       |
| ----------------------------- | ----------------------- | ------------------------------- |
| PostgreSQL 18                 | `5433`                  | `sms-gateway-nest-postgres`     |
| Redis 8                       | `6381`                  | `sms-gateway-nest-redis`        |
| API                           | `5000` (`PORT`)         | `sms-gateway-nest-api`          |
| Mock carrier                  | `5002` (`CARRIER_PORT`) | `sms-gateway-nest-mock-carrier` |
| Worker (one or more)          | none                    | `sms-gateway-nest-worker-1`, …  |
| Migrations and seed (one-off) | none                    | `sms-gateway-nest-migrate`      |

Host ports are set in `.env` (`POSTGRES_PORT`, `REDIS_PORT`, `CARRIER_PORT`). They avoid 5432 and 6379 so they don't clash with a locally installed PostgreSQL or Redis.

## Mock carrier

A second Nest app in `apps/mock-carrier/` that plays the mobile operator. It shares the API's code base and Docker image but nothing at runtime: its own entry point (`main.ts`), root module (`CarrierModule`) and settings. Start it in Docker with `docker compose up -d mock-carrier`, or on the host with `yarn carrier:dev`.

- `POST /submit` takes `{ message_id, to, from, text, encoding }` and returns `200 { carrier_id }`, or fails on purpose: `429` above 50 accepted submits per second, about 3% `503`, about 1% `400 INVALID_DESTINATION`, about 1% no response for 5 s (the message is still accepted).
- A submit with a `message_id` it already accepted returns the same `carrier_id` and sends no new DLR.
- 0.5 to 10 s after accepting, it sends `POST {CARRIER_GATEWAY_URL}/carrier/dlr` with `{ carrier_id, status, timestamp }`, signed in `X-Signature` (hex HMAC-SHA256 of the body with `DLR_SECRET`). About 10% of DLRs are sent twice and about 5% before the submit response.
- Every rate and delay has a `CARRIER_*` variable; all are required (except `CARRIER_PORT`) and listed with the task's values in `.env.example`; the rules for each are in `apps/mock-carrier/src/carrier.env.ts`. Each submit and DLR is logged: `docker logs -f sms-gateway-nest-mock-carrier`.
- In Docker it sends DLRs to `host.docker.internal:${PORT}`, which reaches the API both when it runs in Docker and when it runs on the host with `yarn dev`.

Try it:

```bash
curl -X POST localhost:5002/submit -H 'Content-Type: application/json' \
  -d '{"message_id":"m1","to":"+8801711000001","from":"ACME","text":"Your OTP is 4821","encoding":"GSM7"}'
```

## Worker

A third Nest app in `apps/worker/`, with no HTTP server. It submits queued messages to the carrier and saves the result. Start it in Docker with `docker compose up -d worker` (several with `--scale worker=2`), or on the host with `yarn worker:dev`.

- **Queue:** the `messages` table. A message is due when it is `ACCEPTED` or `QUEUED`, `next_attempt_at` has passed and no lease (`locked_until`) is on it. A claim takes one with `FOR UPDATE SKIP LOCKED` and sets a lease of `WORKER_LEASE_MS`, so a crashed worker's message is claimed again when the lease runs out.
- **Fairness:** claims take tenants in turn (round robin), so one tenant's big campaign never blocks another tenant's OTP.
- **Rate limit:** every submit reserves the next free time in Redis, one every `1000 / WORKER_RATE_LIMIT_PER_SECOND` ms, shared by all workers.
- **Outcome:** `200` → `SUBMITTED` (and an early DLR is applied); `429`, `503`, a timeout or a network error → `QUEUED` with a backoff of 1, 2, 4 … 30 s; `400` or no retries left (`WORKER_MAX_ATTEMPTS`) → `FAILED` and refunded once.
- A retry sends the same `message_id`, so a carrier that already took the message returns the same `carrier_id` instead of sending a second SMS.
- **Idle:** when the queue is empty, only one slot per worker polls (every `WORKER_POLL_MS`, for retries and expired leases); the others wait. After saving messages, the send API publishes on the Redis channel `queue:new-messages`, which wakes every worker's slots at once. If Redis is down, the poll still finds the messages.
- **Webhooks:** a separate loop in the same worker sends the `webhook_deliveries` outbox with its own `WEBHOOK_CONCURRENCY` slots, so tenant endpoints never hold up submits. A claim moves `next_attempt_at` forward as its lease.
- `WORKER_CONCURRENCY` slots run side by side in each worker. Settings are in `.env.example`; the rules for each are in `apps/worker/src/worker.env.ts`. Retries and failures are logged: `docker compose logs -f worker`.

## Connect with DataGrip

New data source → PostgreSQL:

| Field    | Value                         |
| -------- | ----------------------------- |
| Host     | `localhost`                   |
| Port     | `5433` (`POSTGRES_PORT`)      |
| Database | `sms_gateway` (`POSTGRES_DB`) |
| User     | `admin` (`POSTGRES_USER`)     |
| Password | `admin` (`POSTGRES_PASSWORD`) |

Or paste the URL: `jdbc:postgresql://localhost:5433/sms_gateway`
