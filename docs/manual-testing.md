# Manual testing

A step-by-step test of the whole system by hand, from an empty database to the load test. Each step says what to do and what to expect.

- Most steps use Swagger at `http://localhost:5000/docs`. Click **Authorize** to set the tenant's API key.
- Some steps use a terminal, where Swagger can't do the job (the live stream, signed DLRs, killing the worker).
- Run terminal commands from the repo folder.

| Tenant    | API key                  |
| --------- | ------------------------ |
| Acme Bank | `acme-test-key-0001`     |
| ShopFast  | `shopfast-test-key-0001` |

Money is in minor units: `100000000` is 1,000,000.00, and `35` is 0.35.

## Checklist

- [ ] 0. Setup
- [ ] 1. Auth and balance
- [ ] 2. Quote
- [ ] 3. Send one SMS
- [ ] 4. Validation
- [ ] 5. Idempotency
- [ ] 6. Batch
- [ ] 7. Tenant isolation
- [ ] 8. DLR signature
- [ ] 9. Webhooks
- [ ] 10. Carrier failures
- [ ] 11. Worker crash
- [ ] 12. Load test

---

## Phase 0: Setup (dev mode)

Postgres and Redis run in Docker. The API, the mock carrier and the worker each run in their own terminal tab, in watch mode.

**0.1 Delete old data.** ⚠️ This deletes all local Postgres and Redis data. The seed in 0.4 creates the tenants and prices again.

```bash
docker compose down -v
```

**0.2 Start Postgres and Redis.**

```bash
docker compose up -d --wait postgres redis
```

**0.3 Install and apply the migrations.**

```bash
source ~/.nvm/nvm.sh && nvm use && yarn install
```

```bash
yarn migrate:deploy
```

**0.4 Seed the tenants and prices.**

```bash
yarn db:seed
```

**0.5 Start the three apps, each in its own tab.**

| Tab          | Command            | Wait for                      |
| ------------ | ------------------ | ----------------------------- |
| API          | `yarn dev`         | `API is running` box          |
| Mock carrier | `yarn carrier:dev` | `Mock carrier is running` box |
| Worker       | `yarn worker:dev`  | `Worker is running` box       |

**0.6 Check health.**

```bash
curl -s http://localhost:5000/health | jq
```

```bash
curl -s http://localhost:5002/health | jq
```

---

## Phase 1: Auth and balance

Use **Tenants → `GET /v1/balance`**.

**1.1 No API key.** Don't authorize. Execute.
Expect `401` with `"Missing API key"`.

**1.2 Wrong API key.** Authorize with `wrong-key`. Execute.
Expect `401` with `"Invalid API key"`.

**1.3 Acme's balance.** Log out, authorize with `acme-test-key-0001`. Execute.
Expect `200`, `balance` and `openingBalance` both `100000000`, all `counts` 0.

---

## Phase 2: Quote

Use **Messages → `POST /v1/messages/quote`**. A quote saves and charges nothing.

**2.1 English to Bangladesh.** Expect `GSM7`, `segments: 1`, `price: 35`.

```json
{ "to": "+8801711000001", "text": "Your OTP is 123456" }
```

**2.2 Bangla to the UAE.** Expect `UCS2`, `segments: 1`, `price: 120`.

```json
{ "to": "+971501234567", "text": "আপনার কোড ১২৩৪" }
```

**2.3 No price for the destination.** Expect `400` with `"to: no price for destination +14155550100"`.

```json
{ "to": "+14155550100", "text": "hi" }
```

**2.4 Balance unchanged.** Execute `GET /v1/balance`. Still `100000000`.

---

## Phase 3: Send one SMS

**3.1 Open the live stream in a terminal.** Swagger can't show a stream, so use curl. Leave it running.

```bash
curl -N -H "X-API-Key: acme-test-key-0001" http://localhost:5000/v1/stream
```

Expect `event: ready` at once, then a `ping` from time to time.

**3.2 Send.** Use **Messages → `POST /v1/messages`** as Acme, with no `Idempotency-Key`.

```json
{
  "to": "+8801711000001",
  "from": "ACME",
  "text": "Your OTP is 123456",
  "client_ref": "test-3"
}
```

Expect `202` with `data.uid` (copy it), `status: ACCEPTED`, `segments: 1`, `price: 35`.

**3.3 Watch the stream.** Within about 10 s:

- `ACCEPTED`
- `SUBMITTED`, well under 1 s later
- `DELIVERED`, 0.5–10 s later (the DLR delay is random)

The mock carrier fails on purpose, so about 1 run in 10 is different: `QUEUED` then a retry (503 or timeout), `FAILED` (400), or `UNDELIVERED` / `EXPIRED`. All are valid. With 10 messages, seeing no `QUEUED` is normal (about 4% per message).

**3.4 History.** Use **`GET /v1/messages/{uid}`**.
Expect the final status, `attempts: 1`, `submittedAt` and `completedAt` set, and events `ACCEPTED` → `SUBMITTED` → `DELIVERED` (note `DLR DELIVRD`).

**3.5 Balance.** Expect 35 less per message sent. A `FAILED` message is refunded.

---

## Phase 4: Validation

**Send tests:** use **`POST /v1/messages`**, no `Idempotency-Key`. All give `400` and charge nothing.

**4.1 `to` is not E.164.** Expect a `to` error in `data`.

```json
{ "to": "01711000001", "from": "ACME", "text": "hi" }
```

**4.2 `from` is longer than 11 characters.** Expect a `from` error.

```json
{ "to": "+8801711000001", "from": "ACMEBANKLIMITED", "text": "hi" }
```

**4.3 Empty `text`.** Expect a `text` error.

```json
{ "to": "+8801711000001", "from": "ACME", "text": "" }
```

**Segment tests:** use **`POST /v1/messages/quote`**.

**4.4 161 × `A`.** One over the 160 limit. Expect `GSM7`, `units: 161`, `segments: 2`, `price: 70`.

```json
{
  "to": "+8801711000001",
  "text": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
}
```

**4.5 71 × `ক`.** One over the 70 limit. Expect `UCS2`, `units: 71`, `segments: 2`, `price: 70`.

```json
{
  "to": "+8801711000001",
  "text": "ককককককককককককককককককককককককককককককককককককককককককককককককককককককককককককককককককককককক"
}
```

**4.6 159 × `A` + `€`.** `€` counts as 2, so 161 units. Expect `GSM7`, `units: 161`, `segments: 2`.

```json
{
  "to": "+8801711000001",
  "text": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA€"
}
```

**4.7 Balance unchanged.**

---

## Phase 5: Idempotency

Use **`POST /v1/messages`** as Acme. Note the balance first.

**5.1 First send with a key.** `Idempotency-Key` = `otp-test-5`.

```json
{ "to": "+8801711000001", "from": "ACME", "text": "Your OTP is 555555" }
```

Expect `202` with a new `uid`.

**5.2 Same key, same body.** Execute again.
Expect the same response with the **same `uid`**. No new `ACCEPTED` in the stream.

**5.3 Balance.** 35 less than the note, not 70.

**5.4 Same key, different body.** Keep `otp-test-5`, change the text to `"Your OTP is 666666"`.
Expect `422` with `"Idempotency-Key was already used with a different request"`.

**5.5 A failed request doesn't use up the key.** Key `otp-test-5b`, bad body:

```json
{ "to": "01711000001", "from": "ACME", "text": "hi" }
```

Expect `400`. Then the same key with a good body:

```json
{ "to": "+8801711000001", "from": "ACME", "text": "hi" }
```

Expect `202`.

**5.6 Keys belong to one tenant.** Authorize as ShopFast, send 5.1's body with `otp-test-5`.
Expect `202` with a **new** uid. Switch back to Acme.

---

## Phase 6: Batch

Use **`POST /v1/messages/batch`**, no `Idempotency-Key`. The body is `{ "messages": [ ... ] }`, not a bare array. Note the balance first.

**6.1 One item fails validation.** Expect `400` naming `messages.1.to`. Nothing is saved.

```json
{
  "messages": [
    { "to": "+8801711000001", "from": "ACME", "text": "one" },
    { "to": "01711000002", "from": "ACME", "text": "two" },
    { "to": "+8801711000003", "from": "ACME", "text": "three" }
  ]
}
```

**6.2 One item has no price.** Expect `400` with `"messages.2.to: no price for destination +14155550100"`. Nothing is saved.

```json
{
  "messages": [
    { "to": "+8801711000001", "from": "ACME", "text": "one" },
    { "to": "+971501234567", "from": "ACME", "text": "two" },
    { "to": "+14155550100", "from": "ACME", "text": "three" }
  ]
}
```

**6.3 Balance unchanged.**

**6.4 Good batch.**

```json
{
  "messages": [
    {
      "to": "+8801711000001",
      "from": "ACME",
      "text": "Batch one",
      "client_ref": "batch-6"
    },
    {
      "to": "+971501234567",
      "from": "ACME",
      "text": "Batch two",
      "client_ref": "batch-6"
    },
    {
      "to": "+8801711000003",
      "from": "ACME",
      "text": "ব্যাচ তিন",
      "client_ref": "batch-6"
    }
  ]
}
```

Expect `202`, `count: 3`, `totalPrice: 190` (35 + 120 + 35), 3 items each with its own `uid`.

**6.5 Balance.** 190 less than the note.

**6.6 List the batch** after about 10 s. **`GET /v1/messages`** with `client_ref` = `batch-6`.
Expect `total: 3`, all final, `UCS2` on the Bangla one.

---

## Phase 7: Tenant isolation

`from` is only the sender ID shown on the phone. It doesn't say which tenant owns a message: use the API key you sent it with.

**7.1 Acme reads its own message.** As Acme, **`GET /v1/messages/{uid}`** with an Acme uid from phase 3. Expect `200`.

**7.2 ShopFast can't read it.** Authorize as ShopFast, same request.
Expect `404` with `"Message not found"`.

**7.3 Unknown ID.** As ShopFast, uid `zzzzzzzzzz`. Expect the same `404` as 7.2, so ShopFast can't tell an Acme message exists.

**7.4 ShopFast's list.** **`GET /v1/messages`**. Only ShopFast's messages. With `client_ref` = `test-3`, `total: 0`.

**7.5 Separate balances.** **`GET /v1/balance`** as each tenant. Each matches only its own sends.

**7.6 Separate streams.** Open ShopFast's stream:

```bash
curl -N -H "X-API-Key: shopfast-test-key-0001" http://localhost:5000/v1/stream
```

Send one SMS as Acme. ShopFast's stream shows nothing but `ping`.

---

## Phase 8: DLR signature

Pick a final Acme message and its carrier ID. The carrier ID is in the `SUBMITTED` event note (`carrier_id c-…`) of **`GET /v1/messages/{uid}`**. The steps below use `c-a6215cceb23e6878`; replace it with yours.

**8.1 No signature.** **Carrier → `POST /carrier/dlr`**, `X-Signature` empty.

```json
{
  "carrier_id": "c-a6215cceb23e6878",
  "status": "DELIVRD",
  "timestamp": "2026-12-09T10:00:00.000Z"
}
```

Expect `401` with `"Missing signature"`. If Swagger refuses to send without the header:

```bash
curl -s -X POST http://localhost:5000/carrier/dlr -H "Content-Type: application/json" -d '{"carrier_id":"c-a6215cceb23e6878","status":"DELIVRD","timestamp":"2026-12-09T10:00:00.000Z"}' | jq
```

**8.2 Wrong signature.** Same body, `X-Signature` = `abc123`. Expect `401` with `"Invalid signature"`.

**8.3 Nothing changed.** The message keeps its final status, with no new event.

**8.4 Valid signature on a final message.** Use curl: the signature is computed on the exact body bytes (every character, space and line break), which Swagger can't do. Reads `DLR_SECRET` from `.env`.

```bash
BODY='{"carrier_id":"c-a6215cceb23e6878","status":"DELIVRD","timestamp":"2026-12-09T10:00:00.000Z"}'; curl -s -X POST http://localhost:5000/carrier/dlr -H "Content-Type: application/json" -H "X-Signature: $(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$(grep '^DLR_SECRET=' .env | cut -d= -f2)" -hex | awk '{print $NF}')" -d "$BODY" | jq
```

Expect `200` with `"DLR ignored: the message already has a final status"`.

**8.5 Still final.** The status didn't change. Status only moves forward.

---

## Phase 9: Webhooks

The mock carrier's `POST /tenant-webhook` plays the tenant's own server. It logs each webhook and answers `503` to about 1 in 5.

**9.1 Set the callback URL.** As Acme, **Tenants → `PUT /v1/callback-url`**:

```json
{ "url": "http://localhost:5002/tenant-webhook" }
```

Expect `"Callback URL saved"`. Only messages that become final after this get a webhook.

**9.2 Send a batch of 10** with **`POST /v1/messages/batch`**:

```json
{
  "messages": [
    {
      "to": "+8801711000001",
      "from": "ACME",
      "text": "wh 1",
      "client_ref": "wh-9"
    },
    {
      "to": "+8801711000002",
      "from": "ACME",
      "text": "wh 2",
      "client_ref": "wh-9"
    },
    {
      "to": "+8801711000003",
      "from": "ACME",
      "text": "wh 3",
      "client_ref": "wh-9"
    },
    {
      "to": "+8801711000004",
      "from": "ACME",
      "text": "wh 4",
      "client_ref": "wh-9"
    },
    {
      "to": "+8801711000005",
      "from": "ACME",
      "text": "wh 5",
      "client_ref": "wh-9"
    },
    {
      "to": "+8801711000006",
      "from": "ACME",
      "text": "wh 6",
      "client_ref": "wh-9"
    },
    {
      "to": "+8801711000007",
      "from": "ACME",
      "text": "wh 7",
      "client_ref": "wh-9"
    },
    {
      "to": "+8801711000008",
      "from": "ACME",
      "text": "wh 8",
      "client_ref": "wh-9"
    },
    {
      "to": "+8801711000009",
      "from": "ACME",
      "text": "wh 9",
      "client_ref": "wh-9"
    },
    {
      "to": "+8801711000010",
      "from": "ACME",
      "text": "wh 10",
      "client_ref": "wh-9"
    }
  ]
}
```

**9.3 Mock carrier tab.** About 15 s. One line per message:

- `Webhook {"message_id":"…","status":"DELIVERED","client_ref":"wh-9",…} -> 200`
- about 2 of 10 as `Webhook <uid> -> 503 (on purpose)`

**9.4 Worker tab.** For each `503`: `Webhook <id> retry in ~1000 ms (attempt 1: HTTP 503)`, then the webhook arrives again.

**9.5 One webhook per message.** Each `wh-9` message ends with one `-> 200`. Duplicate DLRs don't cause a second webhook.

**9.6 Turn webhooks off.** **`PUT /v1/callback-url`** with:

```json
{ "url": null }
```

Expect `"Callback URL removed"`. A new SMS gives no webhook line.

---

## Phase 10: Carrier failures

The normal failure rates are too low to see in a small test, so raise them for a while.

**10.1 Raise the rates** in `.env`, then restart the mock carrier tab (it reads `.env` only at startup):

```
CARRIER_503_RATE=0.3
CARRIER_400_RATE=0.1
CARRIER_TIMEOUT_RATE=0.1
CARRIER_DLR_DUPLICATE_RATE=0.5
CARRIER_DLR_EARLY_RATE=0.3
```

**10.2 Send 20.** Note Acme's balance, then **`POST /v1/messages/batch`**:

```json
{
  "messages": [
    {
      "to": "+8801711000101",
      "from": "ACME",
      "text": "fail test 1",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000102",
      "from": "ACME",
      "text": "fail test 2",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000103",
      "from": "ACME",
      "text": "fail test 3",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000104",
      "from": "ACME",
      "text": "fail test 4",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000105",
      "from": "ACME",
      "text": "fail test 5",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000106",
      "from": "ACME",
      "text": "fail test 6",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000107",
      "from": "ACME",
      "text": "fail test 7",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000108",
      "from": "ACME",
      "text": "fail test 8",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000109",
      "from": "ACME",
      "text": "fail test 9",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000110",
      "from": "ACME",
      "text": "fail test 10",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000111",
      "from": "ACME",
      "text": "fail test 11",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000112",
      "from": "ACME",
      "text": "fail test 12",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000113",
      "from": "ACME",
      "text": "fail test 13",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000114",
      "from": "ACME",
      "text": "fail test 14",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000115",
      "from": "ACME",
      "text": "fail test 15",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000116",
      "from": "ACME",
      "text": "fail test 16",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000117",
      "from": "ACME",
      "text": "fail test 17",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000118",
      "from": "ACME",
      "text": "fail test 18",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000119",
      "from": "ACME",
      "text": "fail test 19",
      "client_ref": "f-10"
    },
    {
      "to": "+8801711000120",
      "from": "ACME",
      "text": "fail test 20",
      "client_ref": "f-10"
    }
  ]
}
```

Expect `202`, `count: 20`, `totalPrice: 700`. Wait about 30 s.

**10.3 `503` → retry.** Worker tab: `Message UID -<uid> retry in ~1000 ms (attempt 1: HTTP 503)`. Open that uid: `attempts` 2 or more, `QUEUED` in `events`, final status at the end.

**10.4 Timeout → no second SMS.** Carrier tab: `SUBMIT <uid> -> timeout (accepted as c-XXXX)`. About 3 s later the worker logs a retry with `timeout after 3000 ms`. On the retry the carrier logs `SUBMIT <uid> -> 200 c-XXXX (already accepted)` with the **same** `c-XXXX`. The message has one `SUBMITTED` event.

**10.5 `400` → `FAILED` and refunded.** Worker tab: `<uid> failed and refunded: HTTP 400 INVALID_DESTINATION`. Count `FAILED` in `client_ref` = `f-10` as **F**.

**10.6 Early DLR.** Carrier tab: `SUBMIT <uid> -> early DLR first (c-…)`. The message has a final event noted `DLR …, arrived before the submit response`.

**10.7 Duplicate DLR.** Carrier tab: a carrier ID with two `DLR c-…` lines. Its message has one final event.

**10.8 Balance.** Note − 35 × (20 − F).

**10.9 Put the rates back** and restart the mock carrier tab:

```
CARRIER_503_RATE=0.03
CARRIER_400_RATE=0.01
CARRIER_TIMEOUT_RATE=0.01
CARRIER_DLR_DUPLICATE_RATE=0.1
CARRIER_DLR_EARLY_RATE=0.05
```

---

## Phase 11: Worker crash

Ctrl+C is a clean stop: the worker finishes the messages it holds before it exits. A crash means killing the worker with no warning, so we use `kill -9`.

Make sure the `.env` rates are back to normal from 10.9, and the worker is running (`Worker is running` box).

**11.1 Note Acme's balance.**

**11.2 Send 1,000 messages.** At 50/s they take about 20 s, enough time to kill the worker in the middle.

```bash
jq -n '{messages: [range(1;1001) | {to: ("+88017110" + ((10000 + .) | tostring)), from: "ACME", text: "crash test \(.)", client_ref: "crash-11"}]}' | curl -s -X POST http://localhost:5000/v1/messages/batch -H "X-API-Key: acme-test-key-0001" -H "Content-Type: application/json" -d @- | jq '{status, count: .data.count, totalPrice: .data.totalPrice}'
```

Expect `202`, `count: 1000`, `totalPrice: 35000`.

**11.3 Kill the worker within about 5 s.**

```bash
kill -9 $(pgrep -f "dist/apps/worker/src/main")
```

The worker tab stops with no `Worker stopped` line. Up to 20 messages were in flight and are stuck with a lease (`locked_until`). If `kill` prints its usage text, no worker was running: restart the worker tab and try again.

**11.4 Stuck.** **`GET /v1/balance`**: some messages stay `ACCEPTED` and the counts stop moving.

**11.5 Start the worker again.** In the worker tab, Ctrl+C if the watcher is still running, then:

```bash
yarn worker:dev
```

The untouched messages start at once. The ones that were in flight wait until their 30 s lease runs out.

**11.6 All final** after about 60 s. **`GET /v1/messages`** with `client_ref` = `crash-11` and `status` = `ACCEPTED`, then `QUEUED`, then `SUBMITTED`: each `total: 0`.

**11.7 No second SMS.** Carrier tab, just after the restart: `(already accepted)` lines. The carrier took these before the kill; the retry sent the same `message_id` and got the same `carrier_id` back.

**11.8 Balance.** Count `FAILED` in `crash-11` as **F**. Note − 35 × (1000 − F).

---

## Phase 12: Load test

Sends 10,000 ShopFast messages in 10 batches of 1,000, and one Acme OTP per second until ShopFast's backlog is drained. Takes about 4–5 minutes. Needs the three apps running and the normal `.env` rates.

**12.1 Run it.**

```bash
yarn load-test
```

Expect `Accepted 10000 ShopFast messages`, progress lines every 2 s, `ShopFast backlog drained; sent N OTPs`, then the report.

**12.2 Check the report.**

| Line                                   | Expect                            | Proves                                          |
| -------------------------------------- | --------------------------------- | ----------------------------------------------- |
| `Average submit rate`                  | below 50 msg/s                    | the shared speed limit holds                    |
| OTP p50 / p95 (accepted → `SUBMITTED`) | under 1 s                         | OTPs don't wait behind the campaign             |
| `Final states`                         | about 90% `DELIVERED`, 7%, 3%, 1% | every message reached a final status            |
| `Billing check`                        | PASS for both tenants             | one charge per message, one refund per `FAILED` |
| `Result`                               | `PASS`                            |                                                 |

**12.3 Worker tab while it runs.** Some `HTTP 503` retries are normal. Many `HTTP 429` would mean going over the carrier's limit; a rare one can happen.

The report from one run is in the README's [Results](../README.md#results) section.

---

## Not covered here

These are hard to do by hand and are covered by the integration tests (`yarn test:int`):

- `402` when the balance is too low
- many sends at the same moment never take the balance below zero
- a webhook marked `FAILED` after `WEBHOOK_MAX_ATTEMPTS`
