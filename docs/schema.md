# Database Schema

PostgreSQL, managed with Prisma. `prisma/schema.prisma` implements this design; `prisma/migrations` holds the SQL.

## Conventions

- Table and column names are `snake_case`; tables are plural. Prisma models are `PascalCase` singular and map to them with `@@map` / `@map`.
- Every table has two ids: `id bigserial` (primary key, used by foreign keys and joins) and `uid text default generate_uid()` (a unique 10-character random id from `0-9a-zA-Z`, the only id exposed by the API). `generate_uid()` is created in the `init` migration.
- Money is a whole number in **minor units** (1 = 0.01 of the billing currency), so sums are exact.
- Timestamps are `timestamp(3)` (no time zone). Prisma always stores them in UTC.
- Fixed value sets are Postgres enums, named in `PascalCase` like their Prisma enums. Values that grow over time are `text`.
- Rules Prisma can't express (CHECK constraints, the `generate_uid()` function) are added by hand in the migration SQL.
- No soft deletes.

## ER diagram

```mermaid
erDiagram
    tenants ||--o{ messages : sends
    tenants ||--o{ ledger_entries : "is billed"
    tenants ||--o{ idempotency_keys : uses
    messages ||--o{ message_events : "has history"
    messages ||--o{ ledger_entries : "charged / refunded"
    messages ||--o| webhook_deliveries : "notifies"
    tenants ||--o{ webhook_deliveries : receives

    tenants {
        bigint id PK
        text api_key_hash UK
        int opening_balance
        int balance
    }
    messages {
        bigint id PK
        bigint tenant_id FK
        MessageStatus status
        timestamp next_attempt_at
        text carrier_id UK
    }
    message_events {
        bigint id PK
        bigint message_id FK
        MessageStatus status
    }
    ledger_entries {
        bigint id PK
        bigint tenant_id FK
        bigint message_id FK
        LedgerType type
        int amount
    }
    idempotency_keys {
        bigint id PK
        bigint tenant_id FK
        text key
        text request_hash
    }
    webhook_deliveries {
        bigint id PK
        bigint message_id FK
        WebhookStatus status
    }
    prices {
        bigint id PK
        text prefix UK
        int price_per_segment
    }
    pending_dlrs {
        bigint id PK
        text carrier_id
        CarrierDlrStatus status
    }
```

## Enums

| Enum               | Values                                                                             |
| ------------------ | ---------------------------------------------------------------------------------- |
| `MessageStatus`    | `ACCEPTED`, `QUEUED`, `SUBMITTED`, `DELIVERED`, `UNDELIVERED`, `EXPIRED`, `FAILED` |
| `Encoding`         | `GSM7`, `UCS2`                                                                     |
| `LedgerType`       | `CHARGE`, `REFUND`                                                                 |
| `CarrierDlrStatus` | `DELIVRD`, `UNDELIV`, `EXPIRED` (exactly as the carrier sends them)                |
| `WebhookStatus`    | `PENDING`, `DELIVERED`, `FAILED`                                                   |

## Tables

Every table also has `id`, `uid` and `created_at`; tables that change have `updated_at`. They are left out below.

### `tenants`

A business customer that sends SMS. Created by the seed.

| Column            | Type   | Null | Notes                                                                  |
| ----------------- | ------ | ---- | ---------------------------------------------------------------------- |
| `name`            | `text` | no   | Unique                                                                 |
| `api_key_hash`    | `text` | no   | Unique. SHA-256 of the API key, as hex; the key itself is never stored |
| `opening_balance` | `int`  | no   | Starting prepaid balance. CHECK `>= 0`                                 |
| `balance`         | `int`  | no   | Current balance. CHECK `>= 0`, so it can never go negative             |
| `callback_url`    | `text` | yes  | Where final status updates are sent                                    |

### `prices`

| Column              | Type   | Null | Notes                                                |
| ------------------- | ------ | ---- | ---------------------------------------------------- |
| `prefix`            | `text` | no   | Unique. Country calling code without `+`, e.g. `880` |
| `country`           | `text` | no   | For display                                          |
| `price_per_segment` | `int`  | no   | CHECK `> 0`                                          |

### `messages`

One SMS. The table is also the queue: a message is due when `status` is `ACCEPTED` or `QUEUED` and `next_attempt_at <= now()`.

| Column            | Type            | Null | Notes                                                                                           |
| ----------------- | --------------- | ---- | ----------------------------------------------------------------------------------------------- |
| `tenant_id`       | `bigint`        | no   | FK → `tenants.id`, on delete restrict                                                           |
| `to_number`       | `text`          | no   | E.164, e.g. `+8801711000001`                                                                    |
| `sender`          | `text`          | no   | Sender ID (`from` in the API)                                                                   |
| `text`            | `text`          | no   |                                                                                                 |
| `client_ref`      | `text`          | yes  | The tenant's own reference                                                                      |
| `encoding`        | `Encoding`      | no   |                                                                                                 |
| `segments`        | `int`           | no   | CHECK `> 0`                                                                                     |
| `price`           | `int`           | no   | `segments × price_per_segment`, charged on accept. CHECK `> 0`                                  |
| `status`          | `MessageStatus` | no   | Default `ACCEPTED`. Only moves forward                                                          |
| `attempts`        | `int`           | no   | Carrier submit attempts so far                                                                  |
| `next_attempt_at` | `timestamp(3)`  | no   | When a worker may try it next. Default `now()`; moved forward on retry                          |
| `locked_until`    | `timestamp(3)`  | yes  | Lease while a worker submits it; after it passes, a crashed worker's message is picked up again |
| `carrier_id`      | `text`          | yes  | Unique. From the carrier's submit response; DLRs are matched by it                              |
| `last_error`      | `text`          | yes  | Last carrier error, for debugging                                                               |
| `submitted_at`    | `timestamp(3)`  | yes  | When it became `SUBMITTED` (OTP latency in the load script)                                     |
| `completed_at`    | `timestamp(3)`  | yes  | When it reached a final status                                                                  |

### `message_events`

The status history of a message, one row per change.

| Column       | Type            | Null | Notes                                 |
| ------------ | --------------- | ---- | ------------------------------------- |
| `message_id` | `bigint`        | no   | FK → `messages.id`, on delete cascade |
| `status`     | `MessageStatus` | no   | The new status                        |
| `note`       | `text`          | yes  | Why, e.g. `carrier 503, retry in 2s`  |

### `ledger_entries`

Every charge and refund. The billing rule is `balance = opening_balance - SUM(amount)`.

| Column       | Type         | Null | Notes                                               |
| ------------ | ------------ | ---- | --------------------------------------------------- |
| `tenant_id`  | `bigint`     | no   | FK → `tenants.id`, on delete restrict               |
| `message_id` | `bigint`     | no   | FK → `messages.id`, on delete restrict              |
| `type`       | `LedgerType` | no   |                                                     |
| `amount`     | `int`        | no   | CHECK: positive for `CHARGE`, negative for `REFUND` |

Unique `(message_id, type)`: a message is charged at most once and refunded at most once.

### `idempotency_keys`

| Column            | Type     | Null | Notes                                                 |
| ----------------- | -------- | ---- | ----------------------------------------------------- |
| `tenant_id`       | `bigint` | no   | FK → `tenants.id`, on delete cascade                  |
| `key`             | `text`   | no   | The `Idempotency-Key` header. Unique with `tenant_id` |
| `request_hash`    | `text`   | no   | SHA-256 of the request body                           |
| `response_status` | `int`    | yes  | Saved HTTP status of the first response               |
| `response_body`   | `jsonb`  | yes  | Saved body of the first response                      |

### `pending_dlrs`

A DLR that arrived before the carrier's submit response, so its `carrier_id` matches no message yet.

| Column              | Type               | Null | Notes                       |
| ------------------- | ------------------ | ---- | --------------------------- |
| `carrier_id`        | `text`             | no   | Not unique: DLRs can repeat |
| `status`            | `CarrierDlrStatus` | no   |                             |
| `carrier_timestamp` | `timestamp(3)`     | no   | `timestamp` from the DLR    |

### `webhook_deliveries`

The outbox for tenant callbacks: one row per message that reached a final status.

| Column            | Type            | Null | Notes                                         |
| ----------------- | --------------- | ---- | --------------------------------------------- |
| `tenant_id`       | `bigint`        | no   | FK → `tenants.id`, on delete cascade          |
| `message_id`      | `bigint`        | no   | Unique. FK → `messages.id`, on delete cascade |
| `url`             | `text`          | no   | The tenant's `callback_url` at that time      |
| `payload`         | `jsonb`         | no   | Body to POST                                  |
| `status`          | `WebhookStatus` | no   | Default `PENDING`                             |
| `attempts`        | `int`           | no   |                                               |
| `next_attempt_at` | `timestamp(3)`  | no   | Moved forward with backoff on failure         |
| `last_error`      | `text`          | yes  |                                               |

## Indexes

Each index exists for a query that uses it. Unique constraints (`uid`, names, keys) are not repeated here.

| Index                                           | Used by                                                         |
| ----------------------------------------------- | --------------------------------------------------------------- |
| `messages (tenant_id, status, next_attempt_at)` | Worker: next due message of each tenant. List: filter by status |
| `messages (tenant_id, created_at)`              | List: one tenant's messages, newest first, date range           |
| `message_events (message_id)`                   | Message detail: its history                                     |
| `ledger_entries (tenant_id)`                    | Billing check: sum of one tenant's ledger                       |
| `pending_dlrs (carrier_id)`                     | Worker: DLRs waiting for a carrier_id it just saved             |
| `webhook_deliveries (status, next_attempt_at)`  | Webhook loop: next due delivery                                 |

The `client_ref` filter has no index: it is always combined with the tenant and usually a date range, so it reads few rows.

## Design decisions

- **The messages table is the queue.** A message and its queue entry are one row, written in one transaction. Nothing can be saved in one place and missing from the other, and a worker crash loses nothing.
- **Balance is checked twice.** The code charges with `UPDATE tenants SET balance = balance - price WHERE balance >= price`, and a CHECK constraint refuses a negative balance anyway.
- **Ledger amounts carry their sign.** Charges are positive and refunds negative, so the billing check is one `SUM`.
- **DLR statuses keep the carrier's spelling** (`DELIVRD`) in `pending_dlrs`, and are mapped to `MessageStatus` when applied.

## Adding a table

1. Add the model to `prisma/schema.prisma`, following the conventions above.
2. Create the migration with `yarn migrate:dev --create-only --name <name>`, review the SQL, then apply it with `yarn migrate:dev`.
3. Document the table here.
