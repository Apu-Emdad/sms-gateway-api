# SMS Gateway: Documentation

This document explains what the SMS gateway does and how it works. You do not need to read the code to follow it.

## Contents

1. [What is this?](#1-what-is-this)
2. [The parts of the system](#2-the-parts-of-the-system)
3. [The life of a message](#3-the-life-of-a-message)
4. [Money and billing](#4-money-and-billing)
5. [When things go wrong](#5-when-things-go-wrong)
6. [Speed limit and fairness](#6-speed-limit-and-fairness)
7. [Using the API](#7-using-the-api)
8. [Running the project](#8-running-the-project)
9. [Testing](#9-testing)
10. [Where the code lives](#10-where-the-code-lives)
11. [Known limits](#11-known-limits)

---

## 1. What is this?

Businesses want to send SMS to their customers. They do not talk to the phone network directly. They send the SMS to a **gateway**, and the gateway passes it to a **carrier** (the mobile operator), which delivers it to the phone.

This project is that gateway. It:

- takes SMS requests from businesses through an HTTP API,
- charges each business from its prepaid balance,
- sends each SMS to the carrier, without going over the carrier's speed limit,
- tries again when the carrier is busy or slow,
- follows each SMS until the carrier says it was delivered or not,
- tells the business the final result.

There are two example businesses:

| Business  | What it sends                             | What matters                        |
| --------- | ----------------------------------------- | ----------------------------------- |
| Acme Bank | One-time passwords (OTP), a few at a time | Each SMS must go out within seconds |
| ShopFast  | Marketing campaigns, up to 10,000 at once | Large volume, a short delay is fine |

Both share one carrier, which accepts at most **50 SMS per second** in total.

---

## 2. The parts of the system

```
   Tenant (business)
        │  HTTP request with API key
        ▼
   ┌──────────┐      saves        ┌────────────┐
   │   API    │ ────────────────► │ PostgreSQL │ ◄──────────┐
   └──────────┘                   └────────────┘            │
        ▲                               ▲                   │
        │ DLR (signed)                  │ takes waiting SMS │ saves results
        │                               │                   │
   ┌──────────────┐   submit       ┌──────────┐             │
   │ Mock carrier │ ◄───────────── │  Worker  │ ────────────┘
   └──────────────┘                └──────────┘
                                        │
                                        ▼
                                     Redis (speed limit, wake-up signals, live updates)
```

| Part             | What it does                                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------- |
| **API**          | Receives requests from tenants, checks them, charges the balance, saves the SMS. Also receives DLRs.                 |
| **Worker**       | Takes waiting SMS from the database, submits them to the carrier, saves the result. Also sends webhooks.             |
| **Mock carrier** | Pretends to be the mobile operator. It is slow sometimes, fails sometimes, and sends DLRs late or twice, on purpose. |
| **PostgreSQL**   | The database. Holds tenants, SMS, history, money records and the queue.                                              |
| **Redis**        | A fast in-memory store. Used for the shared speed limit, to wake up workers, and for live updates.                   |

The API, the worker and the mock carrier are three separate programs. They share code but run on their own. You can run more than one worker to send faster.

---

## 3. The life of a message

Every SMS has a **status**. It only moves forward, never back.

```
ACCEPTED ──► QUEUED ──► SUBMITTED ──► DELIVERED
    │           │                 ├─► UNDELIVERED
    │           │                 └─► EXPIRED
    └───────────┴──► FAILED
```

| Status        | Meaning                                                                     | Final? |
| ------------- | --------------------------------------------------------------------------- | ------ |
| `ACCEPTED`    | The gateway saved the SMS and charged for it.                               | No     |
| `QUEUED`      | The carrier was busy or slow. The SMS waits to be tried again.              | No     |
| `SUBMITTED`   | The carrier took the SMS. Waiting for the DLR.                              | No     |
| `DELIVERED`   | The carrier says the phone got it.                                          | Yes    |
| `UNDELIVERED` | The carrier says it could not deliver it.                                   | Yes    |
| `EXPIRED`     | The carrier gave up after some time.                                        | Yes    |
| `FAILED`      | The carrier refused it, or all tries were used up. The money is given back. | Yes    |

Every status change is saved in the message's **history** with its time, so you can see exactly what happened to any SMS.

### The journey of one SMS

Acme Bank sends a one-time password to a customer in Bangladesh. Each arrow is labelled with the step number in the journey below.

```mermaid
flowchart LR
  subgraph Client["Tenant"]
    T[Acme Bank]
  end

  subgraph Gateway["SMS gateway"]
    API[API]
    W[Worker]
  end

  subgraph Storage["Storage"]
    DB[(PostgreSQL)]
    R[("Redis<br/>key: carrier:next-submit-at<br/>channel: worker:wake<br/>channel: message-status")]
  end

  subgraph External["Carrier"]
    C[Mock carrier]
  end

  T -- "1. POST /v1/messages" --> API
  API -- "2.a-2.e charge + save ACCEPTED" --> DB
  API -- "3. 202 ACCEPTED + message ID" --> T
  API -- "4. publish worker:wake" --> R
  R -- "5.a wake up" --> W
  W -- "5.b claim + lease" --> DB
  W -- "6. reserve a 20 ms slot" --> R
  W -- "7. POST /submit" --> C
  C -- "7.a 200 carrier_id" --> W
  W -- "7.a.a SUBMITTED / 7.b.a QUEUED / 7.c.a FAILED" --> DB
  C -- "8. POST /carrier/dlr (signed)" --> API
  API -- "8.c DELIVERED + webhook row" --> DB
  W -- "9.a read webhook row" --> DB
  W -- "9.b POST callback URL" --> T
```

1. **Acme Bank sends the SMS.** It calls `POST /v1/messages` with its `X-API-Key`, an optional `Idempotency-Key`, and `to`, `from`, `text`.
2. **The API charges and saves, all in one transaction.**
   - 2.a If an `Idempotency-Key` was sent and was used before, it returns the saved answer and stops here.
   - 2.b It works out the encoding, segments and price.
   - 2.c It takes the price from `tenants.balance`, only if the balance is high enough. If not, it answers `402`.
   - 2.d It saves the SMS in `messages` as `ACCEPTED`.
   - 2.e It writes a `CHARGE` row in `ledger_entries` and an `ACCEPTED` row in `message_events`.
3. **Acme Bank gets an answer right away:** `202` with the message ID and `ACCEPTED`. It does not wait for the carrier.
4. **The API wakes the workers** by publishing on the Redis channel `worker:wake`.
5. **A worker takes the SMS.**
   - 5.a A sleeping worker wakes up. If Redis is down, one worker still checks the table every few seconds.
   - 5.b It claims the next waiting SMS with `FOR UPDATE SKIP LOCKED`, taking tenants in turn, and sets `locked_until` (a 30 s lease) so no other worker takes it.
6. **The worker waits for its turn (rate limiting).** The carrier accepts at most 50 SMS per second, so a Redis script hands out one submit slot every 20 ms, shared by all workers. The next free slot time is kept in the Redis key `carrier:next-submit-at`.
7. **The worker submits it to the carrier** with `POST /submit` and `message_id` = the message ID. It waits at most 3 s.
   - 7.a The carrier answers `200` with its own `carrier_id`.
     - 7.a.a The status becomes `SUBMITTED`, and the `carrier_id` is saved.
     - 7.a.b In the same transaction, it locks the `carrier_id` and checks `pending_dlrs` for a DLR that arrived early (8.b). If one is there, it is applied right away: the status moves on to `DELIVERED` (or `UNDELIVERED`, `EXPIRED`), and the pending row is deleted.
   - 7.b The carrier is busy (`429`, `503`) or does not answer in 3 s.
     - 7.b.a The status becomes `QUEUED`. It is tried again after 1 s, 2 s, 4 s … up to 30 s, from step 5.
     - 7.b.b No answer is a special case: the carrier may have taken the SMS. The message is still set to `QUEUED` and tried again, as in 7.b.a. The retry sends the same `message_id`, so the carrier returns the same `carrier_id` and does not send it again.
   - 7.c The carrier says the SMS is wrong (`400`), or all tries are used up.
     - 7.c.a The status becomes `FAILED`, and a `REFUND` row gives the money back. A row is also added to `webhook_deliveries` (step 9).
8. **The carrier reports the result** with a DLR to `POST /carrier/dlr`.
   - 8.a The API checks the `X-Signature` header. A missing or wrong signature gets `401` and changes nothing.
   - 8.b If the DLR comes before step 7.a.a is saved, no message has that `carrier_id` yet. The DLR is kept in `pending_dlrs`, and step 7.a.b applies it. Both sides lock the same `carrier_id`, so the DLR is never lost between them.
   - 8.c The status moves from `SUBMITTED` to `DELIVERED` (or `UNDELIVERED`, `EXPIRED`). A late or repeated DLR changes nothing. In the same transaction, a row is added to `webhook_deliveries`.
9. **Acme Bank is told**, if it set a callback URL.
   - 9.a The worker's webhook loop reads the waiting rows in `webhook_deliveries`.
   - 9.b It calls the callback URL. If that fails, it tries again later, up to 300 s apart. A slow callback never slows down sending.

### How the price is worked out

- The price depends on the country (from the start of the phone number) and the number of segments.
- Normal text (GSM-7) fits **160** characters in one segment, or **153** per segment when split.
- Text with other characters, such as Bangla or emoji (UCS-2), fits **70** characters, or **67** per segment when split.
- A few characters like `{ } [ ] € ~` count as 2 in normal text.

| Country              | Phone starts with | Price per segment |
| -------------------- | ----------------- | ----------------- |
| Bangladesh           | `+880`            | 0.35              |
| United Arab Emirates | `+971`            | 1.20              |

A number with no price in the table is rejected.

---

## 4. Money and billing

The rules:

- **Pay when accepted.** The money is taken when the SMS is accepted, not later.
- **The balance never goes below zero.** If there is not enough money, the request is refused with `402`. This holds even when many requests arrive at the same moment.
- **Never charge twice.** Each SMS has at most one charge.
- **Refund only when the carrier never took it.** A `FAILED` SMS gets its money back, once. `UNDELIVERED` and `EXPIRED` are not refunded, because the carrier did take the SMS.

Every charge and refund is written to a **ledger** (a money record). The ledger lets anyone check the books:

```
balance = opening balance − sum of all ledger entries
```

A charge is a positive number and a refund is a negative number. The load test checks this rule at the end of every run.

---

## 5. When things go wrong

The gateway is built to stay correct when parts fail. This table shows what happens in each case.

| What goes wrong                                   | What happens                                                                                                                              |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| The tenant sends the same request twice           | With the same `Idempotency-Key`, the second request gets the first answer. No second SMS, no second charge.                               |
| The carrier is busy (`429`, `503`)                | The SMS waits and is tried again later, with longer waits each time.                                                                      |
| The carrier does not answer in time               | Treated as busy and tried again. The retry uses the same SMS id, so a carrier that already took it does not send it twice.                |
| The carrier refuses the SMS (`400`)               | `FAILED` at once, with a refund. It is never retried.                                                                                     |
| A worker crashes in the middle of a submit        | The lock on the SMS runs out after 30 s, and another worker picks it up. Nothing is lost.                                                 |
| The DLR arrives before the carrier's "yes" answer | The DLR is kept aside and applied as soon as the worker saves the carrier's answer. It is never lost.                                     |
| The same DLR arrives twice                        | The second one does nothing. A final status never changes.                                                                                |
| Someone sends a fake DLR                          | Every DLR must carry a valid signature (`X-Signature`). A missing or wrong one is refused with `401` and changes nothing.                 |
| The tenant's webhook server is down or slow       | The webhook is tried again with longer waits (up to 5 minutes apart). Webhooks have their own workers, so sending SMS is not slowed down. |
| Redis is down                                     | Nothing is lost, but no SMS is submitted until Redis is back, because the speed limit lives in Redis. The SMS stay in the queue.          |

---

## 6. Speed limit and fairness

**Speed limit.** The carrier accepts at most 50 SMS per second from the whole gateway. All workers share one counter in Redis, which gives out submit times 20 ms apart. So even with many workers, the total never goes over 50 per second.

**Fairness.** ShopFast may send 10,000 SMS at once. Acme Bank's OTP must not wait behind all of them. So the workers serve tenants **in turns**: one SMS from ShopFast, then one from Acme Bank (if it has any), then ShopFast again, and so on. An OTP sent in the middle of a campaign waits for at most one ShopFast SMS, which is a fraction of a second.

---

## 7. Using the API

Every request needs the tenant's API key in the `X-API-Key` header. The only exceptions are the health check and the DLR route (which uses a signature instead).

Test keys (for local use only):

| Tenant    | API key                  |
| --------- | ------------------------ |
| Acme Bank | `acme-test-key-0001`     |
| ShopFast  | `shopfast-test-key-0001` |

### Routes

| Method and path           | What it does                                                                |
| ------------------------- | --------------------------------------------------------------------------- |
| `POST /v1/messages`       | Send one SMS                                                                |
| `POST /v1/messages/batch` | Send up to 1,000 SMS. If one is invalid, none are sent.                     |
| `POST /v1/messages/quote` | Show the encoding, segments and price of a text. Sends nothing.             |
| `GET /v1/messages`        | List your SMS, newest first. Filter by status, date and your own reference. |
| `GET /v1/messages/{uid}`  | One SMS with its full history                                               |
| `GET /v1/balance`         | Your balance, callback URL and how many SMS are in each status              |
| `PUT /v1/callback-url`    | Set (or remove) the URL for webhooks                                        |
| `GET /v1/stream`          | Live status changes, as they happen (Server-Sent Events)                    |
| `POST /carrier/dlr`       | Used by the carrier to send DLRs. Needs a valid signature.                  |
| `GET /health`             | Is the API up?                                                              |

Full details, with a "try it" button for every route, are in Swagger at `http://localhost:5000/docs`.

### Example: send an SMS

```bash
curl -X POST http://localhost:5000/v1/messages \
  -H "X-API-Key: acme-test-key-0001" \
  -H "Idempotency-Key: otp-123" \
  -H "Content-Type: application/json" \
  -d '{"to": "+8801711000001", "from": "ACME", "text": "Your OTP is 123456"}'
```

The rules for each field:

| Field        | Rule                                                      |
| ------------ | --------------------------------------------------------- |
| `to`         | Full international number: `+`, country code, then digits |
| `from`       | Sender name: 1 to 11 letters or digits                    |
| `text`       | 1 to 1,600 characters                                     |
| `client_ref` | Optional. Your own reference, up to 64 characters         |

The answer comes back at once with status `202` and the SMS in `ACCEPTED` state. Use its `uid` to look it up later.

### Example: check your balance

```bash
curl -H "X-API-Key: acme-test-key-0001" http://localhost:5000/v1/balance
```

### Every answer has the same shape

```json
{
  "status": 202,
  "message": "Message accepted",
  "data": { "...": "..." }
}
```

When something is wrong, `message` says what to fix and `error` names the kind of problem. For a validation error, `data` lists every problem found.

| Code  | Meaning                                                    |
| ----- | ---------------------------------------------------------- |
| `202` | Accepted. The SMS will be sent in the background.          |
| `400` | Something in the request is wrong. `message` says what.    |
| `401` | Missing or wrong API key (or DLR signature).               |
| `402` | Not enough balance.                                        |
| `404` | Not found, or it belongs to another tenant.                |
| `422` | The same `Idempotency-Key` was used with a different body. |

---

## 8. Running the project

### The easy way (Docker only)

You only need [Docker](https://docs.docker.com/get-docker/).

```bash
cp .env.example .env
docker compose up --build
```

This starts everything: the database, Redis, the API, the worker and the mock carrier. It also creates the tables and the test data.

| What         | Address                        |
| ------------ | ------------------------------ |
| API          | `http://localhost:5000`        |
| API docs     | `http://localhost:5000/docs`   |
| Health check | `http://localhost:5000/health` |

### Run more workers

```bash
docker compose up --scale worker=2
```

### For development

See [local-setup.md](local-setup.md). It explains how to run each program on your own machine with live reload.

### Settings

All settings are in the `.env` file. [.env.example](../.env.example) lists every one with a working value. The most useful ones:

| Setting                                                        | What it controls                                 |
| -------------------------------------------------------------- | ------------------------------------------------ |
| `WORKER_CONCURRENCY`                                           | How many SMS one worker handles at the same time |
| `WORKER_RATE_LIMIT_PER_SECOND`                                 | The carrier speed limit (50)                     |
| `WORKER_MAX_ATTEMPTS`                                          | How many times an SMS is tried before `FAILED`   |
| `CARRIER_503_RATE`, `CARRIER_400_RATE`, `CARRIER_TIMEOUT_RATE` | How often the mock carrier fails on purpose      |
| `DLR_SECRET`                                                   | The secret used to sign and check DLRs           |

---

## 9. Testing

| Kind        | Command          | What it checks                                                  |
| ----------- | ---------------- | --------------------------------------------------------------- |
| Unit        | `yarn test`      | Small pieces on their own, such as segment counting             |
| End-to-end  | `yarn test:e2e`  | The API from the outside, with a fake database                  |
| Integration | `yarn test:int`  | The whole system against a real database                        |
| Load test   | `yarn load-test` | 10,000 ShopFast SMS plus OTPs, then a timing and billing report |

The tests cover, among other things:

- counting segments for normal text, special characters, Bangla and emoji,
- the same request sent twice creates one SMS and one charge,
- a DLR that arrives early, and a DLR that arrives twice,
- many sends at once never push the balance below zero,
- a busy carrier is retried and a refused SMS is not,
- a DLR with a missing or wrong signature is refused,
- one tenant cannot read another tenant's SMS.

The integration tests use a separate test database and empty it on each run. How to set it up is in the [README](../README.md#tests).

The load test writes real data to the database. See the [README](../README.md#load-test) for how to run it.

---

## 10. Where the code lives

```
apps/
  api/            the HTTP API
  worker/         submits SMS to the carrier and sends webhooks
  mock-carrier/   the fake mobile operator
libs/
  common/         code shared by all three: checks, error handling, SMS maths
  infra/          database and Redis connections
prisma/           database tables, changes (migrations) and test data (seed)
test/             automated tests
load-test/        the load test script
docs/             this document and others
```

Other documents:

- [README](../README.md): quick reference for setup, API and scripts
- [local-setup.md](local-setup.md): running each part on your own machine
- [schema.md](schema.md): every database table and why it looks the way it does
- [DESIGN.md](DESIGN.md): answers to the design questions

---

## 11. Known limits

These are known and not handled yet:

- **Duplicate SMS if the carrier does not remove repeats.** After a crash or timeout, the gateway sends the same SMS id again. The mock carrier knows the id and does not send twice. A real carrier that does not check ids could send the SMS twice. The tenant is still charged only once.
- **Webhooks may arrive twice.** If the tenant's server answers too late, the gateway sends the webhook again. The tenant should ignore repeats by `message_id`.
- **Webhooks are not signed.** The tenant cannot yet check that a webhook really came from the gateway.
- **An SMS with no DLR stays `SUBMITTED`.** If the carrier never sends a DLR, nothing moves the SMS to a final status.
- **Old records are never cleaned up.** Saved idempotency keys and unused early DLRs stay in the database.
- **Live updates can be missed.** If the connection drops, missed changes are not sent again. `GET /v1/messages` always shows the current state.
- **Built for 50 SMS per second.** Much higher traffic needs changes. [DESIGN.md](DESIGN.md) explains what and why.
