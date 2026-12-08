# Design

How the gateway stays correct when things fail, and where it stops scaling. The tables are described in [schema.md](schema.md).

## The flow in one paragraph

The send API charges the balance, saves the message as `ACCEPTED` and writes a `CHARGE` ledger row, all in one transaction. Worker slots claim due messages from the `messages` table (`FOR UPDATE SKIP LOCKED`, with a lease in `locked_until`), wait for a submit time from a rate limiter shared in Redis, and submit to the carrier. The result is saved in one more transaction: `SUBMITTED`, `QUEUED` again for a retry, or `FAILED` with a refund. The carrier's DLR later moves `SUBMITTED` to `DELIVERED`, `UNDELIVERED` or `EXPIRED`. Every final status writes a webhook row (outbox) in the same transaction, and a separate loop delivers it.

## 1. A crash after the carrier accepts

The dangerous moment: the carrier answered `200` with a `carrier_id`, but the worker dies before it saves `SUBMITTED`.

- **What the database shows:** the message is still `ACCEPTED` or `QUEUED`, with a lease. Nothing is lost, because nothing was committed.
- **Recovery:** after `WORKER_LEASE_MS` (30 s) the lease runs out and any slot claims the message again.
- **No second SMS:** the worker submits with `message_id` = the message `uid`, on every attempt. The carrier remembers the ids it took and returns the same `carrier_id` instead of sending again. So a resubmit only recovers the `carrier_id`.
- **A DLR in between:** the carrier may send the DLR while no message has the `carrier_id` yet. It is stored in `pending_dlrs`. When the worker saves the `carrier_id`, it applies that DLR in the same transaction. The DLR endpoint and the worker both take `pg_advisory_xact_lock` on the `carrier_id`, so the DLR is either found by the worker or finds the saved `carrier_id`, never neither.
- **Two slots at once:** if a slot is slow and its lease runs out, two slots may submit the same message. Every outcome update has `WHERE status IN ('ACCEPTED','QUEUED')`, so only the first one changes anything.
- **Billing:** the charge was made when the message was accepted, so a crash never charges twice or forgets to charge.

**The limit:** this relies on the carrier deduplicating by `message_id`. The mock carrier does, in memory. A real carrier that does not would send the SMS twice in this case. The tenant would still be charged once.

The other crash points are simpler:

| Crash                                  | Result                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------- |
| API, after commit, before the response | The client retries with the same `Idempotency-Key` and gets the saved response              |
| Worker, after claim, before submit     | The lease runs out and the message is claimed again                                         |
| Worker, after `SUBMITTED` is committed | Nothing to recover; the DLR finishes it                                                     |
| Worker, while sending a webhook        | The webhook row stays `PENDING`; its `next_attempt_at` acts as a lease and it is sent again |

## 2. At-least-once and exactly-once

True exactly-once delivery across a network is not possible: a request can succeed and its answer can still be lost. So the gateway sends **at least once** and makes the receiving side **idempotent** (doing the same thing twice has the same effect as once). Where all the state lives in Postgres, one transaction gives exactly-once.

| What                     | Guarantee               | How                                                                                                                    |
| ------------------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Charge                   | Exactly once            | Same transaction as the message; unique `(message_id, type)` on the ledger                                             |
| Refund                   | Exactly once            | Only on the move to `FAILED`, which happens once; the same unique index blocks a second one                            |
| Send request             | Exactly once with a key | `Idempotency-Key`: the same key and body replay the first response                                                     |
| Submit to the carrier    | At least once           | Retries and lease expiry resubmit; the carrier deduplicates by `message_id`                                            |
| Status changes from DLRs | Exactly once            | Forward only: `UPDATE ... WHERE status = 'SUBMITTED'`; a duplicate DLR changes nothing                                 |
| Webhooks                 | At least once           | Outbox row in the same transaction as the final status; retried until a `2xx`; the tenant deduplicates by `message_id` |
| Live stream (SSE)        | At most once            | Redis pub/sub after commit; a missed event is not replayed. The client can read `GET /v1/messages` to catch up         |

## 3. Fairness with 50 tenants

The carrier allows 50 submits per second for everyone together, so tenants share that capacity.

- **How it works now:** for every claim, a worker lists the tenants that have due messages and starts with the one after the tenant it served last (round robin). Each tenant gives its oldest due message. A 10,000-message campaign cannot block another tenant's OTP: the OTP waits for at most one claim per other busy tenant.
- **With 50 busy tenants:** each gets about 1 submit per second at 50/s. An OTP waits behind up to 49 other claims, about 1 second.
- **The gaps:**
  - The turn is per message, not per segment. A tenant sending 5-segment messages uses about 5 times more carrier capacity per turn.
  - Each worker process keeps its own "last tenant", so with several workers the order is only roughly fair.
  - There is no priority. An OTP and a marketing message wait in the same line within a tenant.
  - The tenant list query runs on every claim. It is cheap with 50 tenants, but it is extra work on each message.
- **How to improve it:** weight turns by segments (deficit round robin), keep a priority lane for OTPs, and add an optional per-tenant limit for large tenants.

## 4. What breaks at 1,000 msg/s

The design is sized for the carrier's 50/s. At 20 times that, these go first, roughly in this order:

1. **Worker slots.** A submit takes 20 to 300 ms, so 20 slots handle about 100 per second at most. 1,000/s needs several hundred submits in flight: more slots and more worker processes. Each slot also needs database connections, so the pool size grows too.
2. **Database round trips per message.** Each message costs about 5 transactions: accept, claim (two queries), submit outcome, DLR, webhook. At 1,000/s that is several thousand writes per second, plus `message_events` growing by about 4 rows per message. Fixes: claim many messages per query, submit in batches if the carrier allows it, and write events less often.
3. **The tenant balance row.** Every send updates its tenant's row, so one tenant's single sends run one after another on that row lock. Batches of 1,000 hide this; 1,000 single sends per second from one tenant would not. Fix: split the balance into several rows per tenant (sub-accounts), or reserve credit in larger blocks.
4. **Table size.** 1,000/s is about 86 million messages a day. The `messages` table and its indexes no longer fit in memory, and the queue's index scans slow down. Fix: move final messages out of the hot table (partition by time and archive old partitions), so the queue only holds messages still in progress.
5. **The single rate-limit key.** Every submit runs a Lua script on one Redis key. Redis handles 1,000/s easily, but it is one point of failure: when Redis is down, nothing is submitted.
6. **The live stream channel.** Every API instance receives every status change and filters by tenant. At 1,000/s with several API instances that is a lot of wasted work. Fix: one channel per tenant.

The usual next step at that size is a real message broker (Kafka, RabbitMQ) for the queue, partitioned by tenant, with Postgres kept for the money and the final statuses.
