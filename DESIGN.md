# Design

How the gateway stays correct when things fail, and where it stops scaling. The tables are described in [schema.md](docs/schema.md).

## The flow in one paragraph

The send API charges the balance, saves the message as `ACCEPTED` and writes a `CHARGE` ledger row, all in one transaction. Worker slots claim due messages from the `messages` table (`FOR UPDATE SKIP LOCKED`, with a lease in `locked_until`), wait for a submit time from a rate limiter shared in Redis, and submit to the carrier. The result is saved in one more transaction: `SUBMITTED`, `QUEUED` again for a retry, or `FAILED` with a refund. The carrier's DLR later moves `SUBMITTED` to `DELIVERED`, `UNDELIVERED` or `EXPIRED`. Every final status writes a webhook row (outbox) in the same transaction, and a separate loop delivers it.

## 1. Worker crash after the carrier accepts

The carrier accepts the message, but the worker dies before it saves `SUBMITTED`.

- **Nothing is lost:** the message is still `ACCEPTED` or `QUEUED`. After 30 s (`WORKER_LEASE_MS`), a worker picks it up again.
- **No second SMS:** every attempt sends the same `message_id`. The carrier sees the repeat and returns the same `carrier_id`.
- **No double charge:** the money was taken when the message was accepted.
- **Early DLR:** if the delivery receipt arrives before `carrier_id` is saved, it waits in `pending_dlrs`. The worker applies it when it saves. A database lock on `carrier_id` makes sure it is not missed.
- **Two workers on one message:** only the first one can save the result.

**Risk left:** a carrier that does not check `message_id` would send the SMS twice. The tenant still pays once.

## 2. Can something happen twice? (at least once vs exactly once)

Over a network, a request can succeed but its reply can get lost. So the sender tries again, and the receiver ignores the repeat.

| What | How often | How |
| --- | --- | --- |
| Charge | Exactly once | Saved together with the message. The ledger allows only one charge per message |
| Refund | Exactly once | Only when a message becomes `FAILED`. A second refund is blocked |
| Send request | Exactly once, with a key | The same `Idempotency-Key` and body return the first reply |
| Submit to the carrier | At least once | Retried. The carrier ignores a repeated `message_id` |
| Delivery receipt (DLR) | Exactly once | Counts only while the status is `SUBMITTED`, so a second one does nothing |
| Webhook | At least once | Retried until the tenant replies OK. The tenant ignores repeats by `message_id` |
| Live updates | At most once | A missed update is not sent again. `GET /v1/messages` shows the latest status |

## 3. Fairness with 50 tenants

All tenants share the carrier limit of 50 messages per second.

- **How it works:** workers take turns between tenants with waiting messages. So a 10,000-message campaign cannot block another tenant's OTP.
- **With 50 busy tenants:** each gets about 1 message per second. An OTP waits about 1 second.

**Weak points:**

- A long message uses more carrier capacity, but still counts as one turn.
- With many workers, the turns are only roughly fair.
- Inside one tenant, an OTP has no priority over marketing messages.
- Every message needs an extra query to find the waiting tenants.

**Improvements:** count message length in each turn, give OTPs a fast lane, and limit very large tenants.

## 4. What breaks at 1,000 messages per second

The system is built for 50 per second. At 1,000, these break, roughly in this order:

| What breaks | Why | Fix |
| --- | --- | --- |
| Workers | Even with a higher carrier limit, 20 sending slots do only about 100 messages per second | Add more slots and worker processes |
| Database writes | Each message needs about 5 transactions | Take many messages in one query (taking turns between tenants), save results together, and write fewer events |
| Tenant balance | Each send locks the same row, so sends wait in line | Split the balance into several rows |
| Table size | About 86 million messages a day makes queries slow | Move finished messages to an archive |
| Redis rate limiter | If Redis is down, nothing is sent | Run a backup Redis |
| Live updates | Every API instance receives every update | Use one channel per tenant |

Next step: use a message broker (Kafka or RabbitMQ) as the queue. Postgres still keeps the money and final statuses.
