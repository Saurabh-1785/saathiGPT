# What the TMS sandbox really does

Checked on Wednesday 23 December 2026, 11:56 to 13:02 IST, with a separate tenant named `probe`, by `npm run probe` (section 15.7). Two main runs, the 1-hour repeat and checks 14 to 16 stayed under 28 calls in 61 seconds. Check 13 went over the limit once, on purpose, with your OK. A last read-only count of phones used 46 calls. The masked request and response log is in [tms-probe-raw.md](tms-probe-raw.md). Customer names, phones, address lines and landmarks are masked there; pincodes show only their first 3 digits.

Docs at `/` are 14 lines of plain text. Everything below that they do not say was learned by calling the API.

## Answers

| # | Check | Answer | What it decides |
| --- | --- | --- | --- |
| 1 | Same key twice | Second call returns **200 with the same body** and header `idempotent-replay: true`. One booking, one timeline event. **After 57 minutes** the same key still replays: 200, the replay header, and the **first** answer (morning), even though the shipment had since been re-booked for the evening with another key. No new booking. | Retry with the same key is safe for at least an hour. A replayed body is the old answer, not the current state. |
| 2 | Second re-attempt, new key | **Replaces** the booking: `next_attempt` becomes the new date and slot. Both appear in the timeline as `REATTEMPT_SCHEDULED`. No error. | `second_reattempt` may be `auto` |
| 3 | Same key, different body | 200 with `idempotent-replay: true` and the **first** body. The new body is silently ignored. | We must never reuse a key for a different body. The frozen body per key already guarantees this. |
| 4a | RTO after a re-attempt | Accepted. `status` becomes `RTO_CONFIRMED`, but `next_attempt` **keeps the old booking**. NDR closes. | Read-back for RTO must use `status`, never `next_attempt` |
| 4b | Re-attempt after RTO | **Accepted.** `status` goes back to `REATTEMPT_SCHEDULED`. A later RTO is accepted again. The TMS does not protect an RTO. | `reattempt_after_rto` must be guarded by us |
| 5a | Address twice | Second replaces the first. Both in the timeline as `ADDRESS_UPDATED`. | `second_address` may be `auto` |
| 5b | Address after a booking | Accepted. **The booking stays** (`next_attempt` and status unchanged). Seen twice: run 1 and check 14. | Address after booking is safe (section 5.6 row "different kind") |
| 6 | Shipment after each write | See "Read-back fields" below | `compareWithTms` |
| 7 | Error bodies | Shape `{"error":{"code","message"}}`. Re-attempt: `422 BAD_DATE` "date must be between {today} and {today+3}" for past, too far and Sunday; `422 BAD_SLOT`. Address: `422 BAD_PINCODE` "pincode must be 6 digits"; `422 NOT_SERVICEABLE`. Any write after opt-out: **`409 OPTED_OUT`**. Unknown AWB: `404 NOT_FOUND`. Bad key: `401 UNAUTHORIZED`. | Which errors the customer can fix |
| 7b | Pincode of another city | **Accepted** (Mumbai pincode on a Bengaluru shipment; city stays Bengaluru). The TMS does not check pincode against city. | Our city-prefix check (section 8.5, check 2) is the only guard |
| 7c | Today's morning slot at 12:00 IST | Accepted. The TMS has no slot closing time. | Slot closing times stay our own setting (section 8.4) |
| 8 | Empty landmark | `""` and a missing field are both accepted and stored as `null` | "none" may be saved as empty text |
| 9 | `GET /v1/ndr?awb=` | A **page** (`data` array, `per_page: 1`), not one record. Unknown AWB: 200 with empty `data`. A closed NDR **still appears**, with an extra field `"status":"closed"` (open ones: `"status":"open"`). | Test hook start |
| 10 | List order and page size | Insertion order, oldest first (by `ndr_id`; **not** by `attempted_at`). New NDRs are **appended at the end**. `per_page` above 50 is silently capped at 50. Past the end: 200, empty `data`, `next_page: null`. | Each poll must read all pages, or read from the last page backwards |
| 11 | `POST /v1/sandbox/ndr` | 201 with the full NDR record (same shape as a list row). `language: null` accepted. Unknown `reason_code` accepted without check. **Idempotency-Key is ignored**: the same key twice made two NDRs. All 8 we made were brand **Wakefit**, Mumbai, COD ₹399, one item. AWB format `DLVS` + 8 hex characters (seeded ones are `DLVC28D1nnnnn`). | Demo page |
| 12 | Webhook | Done 24 December, see "Check 12" below. One `POST` per new NDR, about **0.9 s** after it was made, **no repeat** in 9 minutes. Body `{event, data}`, where `data` is the full NDR record, the same shape as a list row; the AWB is at **`data.awb`**. No signature header. There is **no route to list or remove** a webhook. | `webhook.ts`: `data.awb` is one of the paths we already read, so no change |
| 13 | 31 fast reads | Calls 1 to 30 answered (four of them were random 500s, and they count). Call 31: `429 RATE_LIMITED` with `Retry-After: 49`, whole seconds. The burst started at 07:30:08.6 UTC, the 429 came at 07:30:11.0, and calls worked again at **07:31:00**: 11 + 49 = 60. So the TMS counts 30 calls per **clock minute, a fixed window**, not a sliding one. Calls sent during the pause got 429 and did not make the pause longer. | Our 28-in-61-seconds sliding window always stays under it. Honour `Retry-After` in seconds. |
| 14 | Address after a booking (fresh shipment) | The booking stays: status `REATTEMPT_SCHEDULED`, same `next_attempt`. | Answer to question a: **yes** |
| 15 | Opt-out on one AWB, other AWB with the **same phone** | The other AWB still accepts a re-attempt (200) and shows `opted_out: false`. The TMS opt-out is **per AWB**, not per phone. | Answer to question b: **no**. Our own opt-out per phone (section 3.6) is stricter than the TMS. |
| 16 | Booking saved, then opt-out, then the same key again | **200 with `idempotent-replay: true`** and the saved answer. A new key gets `409 OPTED_OUT`. | Answer to question c: **the first result**. The replay is checked before the opt-out. |

## Other facts

- **When an NDR closes.** A re-attempt or an RTO closes it. An address change, a switch to prepaid or an opt-out does **not**; those shipments stay in the open list.
- **Opt-out** sets `opted_out: true` on the shipment and blocks every later write, RTO included, with `409 OPTED_OUT`. The NDR list does not show it.
- **Prepaid.** `payment_mode` becomes `PREPAID_PENDING` (upper case), `payment_link` is set to `https://pay.dellivery.example/{awb}`, and the timeline gets `PAYMENT_LINK_SENT`. The TMS sends the link, as section 1 assumes.
- **Writes without an Idempotency-Key** are accepted.
- **Every sandbox-created NDR uses the same customer**: the same phone, address line, city, brand and amount as the tenant's first seeded NDR; only the name is the one we send. The 2,000 seeded NDRs have 2,000 different phones. Because our opt-out works per phone within a tenant (section 3.6), **one STOP on any sandbox-created NDR opts out every other sandbox-created NDR in that tenant**, and the first seeded one. This affects the demo page in our tenant and any judge who creates NDRs with `POST /v1/sandbox/ndr`. **Checked across tenants:** the probe tenant, a newly created tenant and line 1 of `data/pack/ndr_events.jsonl` all have this same phone (compared by a script that printed only true or false). Decided: the phone goes in `SHARED_TEST_PHONES` (section 3.6).
- **Random 500s.** Run 1: 0 of 60 calls. Run 2: 3 of 64, all reads, all fine on the first retry. No 500 on a write was seen, so a lost write response was not observed directly.
- **No rate-limit headers** on normal responses. No 429 was seen, because we never went over 28 in 61 seconds.
- **Latency.** Most calls 50 to 100 ms from India, a few up to 440 ms.
- **`GET /v1/pincodes/{pin}`** returns 200 `{"pincode","valid","serviceable"}` for every input. A 5-digit pin gives `valid: false`, not an error. `999999` and `100000` are valid but not serviceable.
- **Timeline `detail`** of `ADDRESS_UPDATED` holds `line1` and the full pincode. It must go through the masker before it is saved or logged (section 11.2).

## Read-back fields for `compareWithTms`

`GET /v1/shipments/{awb}` returns `awb, brand, status, payment_mode, cod_amount, address{line1, landmark, city, pincode}, next_attempt{date, slot} | null, opted_out, timeline[{at, event, detail}]`, plus `payment_link` after prepaid. Write responses return the same fields without `timeline`, `brand` and `cod_amount`.

| Kind | `match` when | Notes |
| --- | --- | --- |
| `reattempt` | `next_attempt.date` and `.slot` equal ours, and `status` is `REATTEMPT_SCHEDULED` | `next_attempt` survives an RTO, so status is needed |
| `address` | `address.pincode` equal, `address.line1` equal after normalising | |
| `prepaid` | `payment_mode` is `PREPAID_PENDING` (or `PREPAID`) | Not lower-case `prepaid` |
| `rto` | `status` is `RTO_CONFIRMED` | |
| `opt_out` | `opted_out` is `true` | |

Status values seen: `NDR`, `REATTEMPT_SCHEDULED`, `RTO_CONFIRMED`. Timeline events seen: `DELIVERY_FAILED`, `REATTEMPT_SCHEDULED`, `ADDRESS_UPDATED`, `RTO_CONFIRMED`, `PAYMENT_LINK_SENT`, `CUSTOMER_OPTED_OUT`. Reason codes seen: `CUSTOMER_NOT_REACHABLE`, `COD_NOT_READY`, `CUSTOMER_REFUSED`, `FUTURE_DELIVERY_REQUESTED`, `ADDRESS_ISSUE`.

## Check 12: the webhook

Run on 24 December 2026, 16:18 UTC. `npm run register-webhook -- --probe` registered the probe tenant's webhook to the live app, then one NDR was made with `POST /v1/sandbox/ndr` on the probe tenant. The live app kept the field and header names of the call, never the values (`GET /api/webhooks/tms/{secret}/recent`).

- **Arrival:** one call, 0.9 s after the NDR was made (the live app's clock against ours). Still only that one call 9 minutes later: no repeats.
- **Body fields:** `event`, `data`, and under `data` the NDR record: `ndr_id`, `awb`, `brand`, `reason_code`, `courier_remark`, `attempt_no`, `attempted_at`, `payment_mode`, `cod_amount`, `customer` (`name`, `phone`, `preferred_language`), `address` (`line1`, `city`, `pincode`), `items`. 18 fields under `data` in all.
- **The AWB** is at `data.awb`, the only field with an AWB-shaped value. Our lookup (`awb`, `data.awb`, `ndr.awb`) finds it. The body holds the customer's name, phone and address, so we still use only the AWB from it and fetch the record from the TMS.
- **Headers:** `content-type`, `user-agent`, `x-dellivery-event`, plus the host's proxy headers (`x-envoy-*`, `x-forwarded-*`, `x-request-*`). No signature or secret header, so the secret in our URL is the only check.
- **Removing a webhook:** the docs list only `POST /v1/webhooks`; `GET` and `DELETE /v1/webhooks` both answer `404 No such route`. The probe webhook therefore stays registered to the live app. A probe call does no harm: the app looks the AWB up in our own tenant, finds nothing and starts no chat.

## The first import and the closed NDRs

The first import against the probe tenant (24 December, 14:17 to 14:20 UTC, throwaway Postgres) saved 1,989 NDRs. A full read at about 16:25 UTC accounts for every one:

- The tenant has 2,000 seeded NDRs (`NDRC28D00001` to `NDRC28D02000`, all present across the open and closed lists) and 12 made by `POST /v1/sandbox/ndr` (AWBs `DLVS…`), 2,012 in all. No NDR is in both lists, and no id repeats.
- At the time of the import, 2,011 existed (the 12th is the check 12 NDR) and 22 were closed: 20 seeded and 2 made, each by a `REATTEMPT_SCHEDULED` or `RTO_CONFIRMED` before 14:17 UTC. 2,011 − 22 = **1,989 open, exactly what the import saved**. The "11 missing" seeded NDRs are the 20 closed seeded ones, less the 9 open made ones that the import also saved.
- 3 more seeded NDRs were closed at 15:24 to 15:25 UTC, after the import, so the open list now holds 1,987.

## 26 December: writes failed for about five hours

On Saturday 26 December 2026, from about **12:00 IST**, `POST /v1/sandbox/ndr` answered **500** `{"code":"INTERNAL","message":"Unexpected error"}` to every call, checked by the owner with curl, outside our app. It was the same with our own key and with the probe key, so it was not our key or our tenant. `POST /v1/shipments/{awb}/reattempt` and `POST /v1/sandbox/tenants` answered 500 as well. `GET /v1/ndr` answered 200 on both keys at the same time.

At **17:12 IST** a booking worked again.

So `/demo` cannot depend on `POST /v1/sandbox/ndr`. After 3 failed tries it uses a saved open NDR of our own tenant (`src/sync/demo.ts`).

## Still to check

- A Sunday inside the 3-day window: on Wednesday, Sunday is day +4, so the `BAD_DATE` answer cannot tell "Sunday" from "too far". Repeat on Thursday 24.
