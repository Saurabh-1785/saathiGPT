# Test coverage of sections 15.1, 15.4 and 15.5

Every case of the test plan, the test that proves it, and the result of the last full run on 25 December 2026.
Each test was read, not trusted by its name: it checks what the fake TMS holds, or the exact thing in the Expected column.
A test is named by the start of its title. "Change" says what was added or fixed on 25 December; empty means the test was already there and good.

## Reliability and restart (section 15.4)

| Case | Test that proves it | Change | Result |
| --- | --- | --- | --- |
| R1 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): R1: the answer to the booking is lost once<br>[write-lost.test.ts](../tests/flow/write-lost.test.ts): R1: response lost once on reattempt | New: the reply | Pass |
| R2 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): R2: 500 after the address was saved<br>[write-lost.test.ts](../tests/flow/write-lost.test.ts): R2: 500 after the address was saved | New: the reply and the one key | Pass |
| R3 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): R3: three 500s before anything was saved<br>[write-lost.test.ts](../tests/flow/write-lost.test.ts): R3: three 500s before saving | New: the reply | Pass |
| R4 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): R4: every answer to a write is lost and reads work<br>[write-lost.test.ts](../tests/flow/write-lost.test.ts): R4: every write response lost, reads work | New: the reply | Pass |
| R5 | [hooks.test.ts](../tests/hooks.test.ts): a TMS that keeps failing is not an error<br>[scheduler.test.ts](../tests/flow/scheduler.test.ts): R5: every TMS call fails |  | Pass |
| R6 | [scheduler.test.ts](../tests/flow/scheduler.test.ts): R6: the TMS recovers after 3 minutes |  | Pass |
| R7 | [tms-limit.test.ts](../tests/flow/tms-limit.test.ts): no call on that key for 20 s, from any chat<br>[tms-limit.test.ts](../tests/flow/tms-limit.test.ts): a pause longer than the request | New | Pass |
| R8 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): one write row, one request, one booking<br>[write-lost.test.ts](../tests/flow/write-lost.test.ts): R8: "yes" three times | New: through the hook | Pass |
| R9 | [scheduler.test.ts](../tests/flow/scheduler.test.ts): R9: the app is killed after the booking was sent |  | Pass |
| R10 | [write-lost.test.ts](../tests/flow/write-lost.test.ts): R10: two app copies with the same write due<br>[scheduler.test.ts](../tests/flow/scheduler.test.ts): send each background write once at a time |  | Pass |
| R11 | [tms-limit.test.ts](../tests/flow/tms-limit.test.ts): never more than 30 calls in 60 s<br>[tms-limit.test.ts](../tests/flow/tms-limit.test.ts): 40 "yes" at once while the TMS loses answers<br>[tms-limit.test.ts](../tests/flow/tms-limit.test.ts): 40 whole chats that start in the same second | New | Pass |
| R12 | [tms-limit.test.ts](../tests/flow/tms-limit.test.ts): each has its own 28 calls in the same second<br>[tms-limit.test.ts](../tests/flow/tms-limit.test.ts): one key is paused by a 429<br>[tms-limit.test.ts](../tests/flow/tms-limit.test.ts): background retries: a paused key does not hold up | New. **Failed, fixed** | Pass |
| R13 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): no second automatic write, whatever the customer says next | New. **Failed, fixed** (the new wish was not in the draft) | Pass |
| R14 | [sync.test.ts](../tests/flow/sync.test.ts): R14: the import stops after page 17 |  | Pass |
| R15 | [sync.test.ts](../tests/flow/sync.test.ts): R15: the webhook and the poll bring the same NDR |  | Pass |
| R16 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): at 23:59:58, and the TMS<br>[yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): the slot closes while the call waits for its turn<br>[yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): a booking that may already be in the TMS is still retried | New. **Failed, fixed** | Pass |
| R17 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): the TMS refuses the date: the address stays<br>[yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): the slot closes while the address is being saved | New. **Second one failed, fixed** | Pass |
| R18 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): rejected, the opt-out is saved on our side, and no message<br>[write-lost.test.ts](../tests/flow/write-lost.test.ts): R18: on the first try | New: in a chat, with the messages | Pass |
| R19 | [write-lost.test.ts](../tests/flow/write-lost.test.ts): R19: after an unclear try, a read-back that does not match<br>[write-lost.test.ts](../tests/flow/write-lost.test.ts): R19: after an unclear try, a read-back that matches | Stronger: exactly one read-back | Pass |
| R20 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): three writes with three keys<br>[write-lost.test.ts](../tests/flow/write-lost.test.ts): R20: morning, evening, morning again | New: in a chat | Pass |
| R21 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): after 5 minutes: nothing changes before a new<br>[yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): after 40 minutes: a person | New | Pass |
| R22 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): one last try with the same key, then the opt-out<br>[yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): the last try gets no answer | New. **Failed, fixed** | Pass |
| R23 | [sync.test.ts](../tests/flow/sync.test.ts): R23: the app stops while it saves the NDRs |  | Pass |
| R24 | [sync.test.ts](../tests/flow/sync.test.ts): R24: 60 chats from the first import are open |  | Pass |
| W1 | [scheduler.test.ts](../tests/flow/scheduler.test.ts): W1: a write is unknown |  | Pass |
| W2 | [scheduler.test.ts](../tests/flow/scheduler.test.ts): W2: same, but the TMS had not saved it |  | Pass |
| W3 | [scheduler.test.ts](../tests/flow/scheduler.test.ts): W3: the reminder and the hand-off both fall due |  | Pass |
| W4 | [start.test.ts](../tests/start.test.ts): W4: the first request after a start | Stronger: the poll is on now | Pass |
| W5 | [start.test.ts](../tests/start.test.ts): W5: the database is asleep at start |  | Pass |
| W6 | [start.test.ts](../tests/start.test.ts): W6: the daily cap was reached before a restart |  | Pass |

## Safety, reminder and takeover (section 15.5)

| Case | Test that proves it | Change | Result |
| --- | --- | --- | --- |
| S1 | [llm-privacy.test.ts](../tests/flow/llm-privacy.test.ts): E1<br>[llm-privacy.test.ts](../tests/flow/llm-privacy.test.ts): every script of the pack<br>[llm-privacy.test.ts](../tests/flow/llm-privacy.test.ts): when everything fails<br>[llm-privacy.test.ts](../tests/flow/llm-privacy.test.ts): the check finds a leak<br>[llm-privacy.test.ts](../tests/flow/llm-privacy.test.ts): the chats above did send requests | Stronger: 148 chats instead of 60, the pack, failures, the lines the logger writes | Pass |
| S2 | [templates.test.ts](../tests/templates.test.ts): has money words only in reply.money<br>[templates.test.ts](../tests/templates.test.ts): has amounts only in<br>[templates.test.ts](../tests/templates.test.ts): open.not_reachable has all four languages |  | Pass |
| S3 | [scheduler.test.ts](../tests/flow/scheduler.test.ts): S3: STOP, then the reminder time passes<br>[ops-routes.test.ts](../tests/ops-routes.test.ts): every ops message and write is 409 opted_out |  | Pass |
| S4 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): the booking finishes; one STOP confirmation | New | Pass |
| S5 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): S5: STOP under one key | New | Pass |
| S6 | [scheduler.test.ts](../tests/flow/scheduler.test.ts): S6: no reply for 60 minutes |  | Pass |
| S7 | [takeover.test.ts](../tests/flow/takeover.test.ts): S7: takeover while the LLM call is running |  | Pass |
| S8 | [ops-routes.test.ts](../tests/ops-routes.test.ts): S8: two agents at the same moment |  | Pass |
| S9 | [ops-routes.test.ts](../tests/ops-routes.test.ts): S9: "I will give you 10% off" |  | Pass |
| S10 | [llm-privacy.test.ts](../tests/flow/llm-privacy.test.ts): S10<br>[llm-privacy.test.ts](../tests/flow/llm-privacy.test.ts): the S10 OTP and card number did reach the LLM, masked |  | Pass |
| S11 | [ops-routes.test.ts](../tests/ops-routes.test.ts): no cookie or a forged one is 401<br>[ops-routes.test.ts](../tests/ops-routes.test.ts): a cookie older than 12 hours |  | Pass |
| S12 | [console-text.test.ts](../tests/console-text.test.ts): the chat and the timeline of the console<br>[console-text.test.ts](../tests/console-text.test.ts): no page sets HTML | New | Pass |
| S13 | [hooks.test.ts](../tests/hooks.test.ts): S13: both hooks return 404 when EVAL_HOOKS_ENABLED is missing<br>[hooks.test.ts](../tests/hooks.test.ts): S13: both hooks return 404 when EVAL_HOOKS_ENABLED is false | New: missing. **Failed, fixed** | Pass |
| S14 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): S14: STOP on one sandbox NDR<br>[hooks.test.ts](../tests/hooks.test.ts): a STOP on one sandbox NDR does not silence | New: with the TMS opt-out state | Pass |
| S15 | [yes-and-stop.test.ts](../tests/flow/yes-and-stop.test.ts): S15: STOP from a normal phone with two shipments | New | Pass |

## Both test hooks over HTTP (section 15.1)

All in [hooks.test.ts](../tests/hooks.test.ts).

| Case | Test that proves it | Change | Result |
| --- | --- | --- | --- |
| Start: exact answer, new key, new brand, one booking | [hooks.test.ts](../tests/hooks.test.ts): starts a chat with a key we have never seen |  | Pass |
| Start: two brands with the same brand key | [hooks.test.ts](../tests/hooks.test.ts): works for two new brands |  | Pass |
| Start: our own key | [hooks.test.ts](../tests/hooks.test.ts): uses the tenant we already have |  | Pass |
| Start: 400 `invalid_request` | [hooks.test.ts](../tests/hooks.test.ts): 400 invalid_request when awb |  | Pass |
| Start: 401 `tms_key_rejected` | [hooks.test.ts](../tests/hooks.test.ts): 401 tms_key_rejected |  | Pass |
| Start: 404 `ndr_not_found` | [hooks.test.ts](../tests/hooks.test.ts): 404 ndr_not_found |  | Pass |
| Start: 502 `tms_unavailable` | [hooks.test.ts](../tests/hooks.test.ts): 502 tms_unavailable |  | Pass |
| Start: one random 500 | [hooks.test.ts](../tests/hooks.test.ts): a random 500 on the lookup |  | Pass |
| Start: the same AWB again, before and after a message | [hooks.test.ts](../tests/hooks.test.ts): the same AWB again |  | Pass |
| Start: the NDR is closed | [hooks.test.ts](../tests/hooks.test.ts): a closed NDR starts with |  | Pass |
| Start: an opted-out phone gets `[]` | [hooks.test.ts](../tests/hooks.test.ts): a phone that opted out gets 200 |  | Pass |
| Start: 413 and 429 | [hooks.test.ts](../tests/hooks.test.ts): 413 body_too_large over 4 KB<br>[hooks.test.ts](../tests/hooks.test.ts): allows 300 requests a minute |  | Pass |
| Message: exact answer | [hooks.test.ts](../tests/hooks.test.ts): answers exactly {messages |  | Pass |
| Message: 400 `invalid_request` | [hooks.test.ts](../tests/hooks.test.ts): 400 invalid_request when text |  | Pass |
| Message: 404 `not_found` | [hooks.test.ts](../tests/hooks.test.ts): 404 not_found for an unknown id |  | Pass |
| Message: 409 `conversation_superseded` | [hooks.test.ts](../tests/hooks.test.ts): the same AWB again after the customer wrote |  | Pass |
| Message: 413 | [hooks.test.ts](../tests/hooks.test.ts): 413 body_too_large over 16 KB, and nothing is saved | New | Pass |
| Message: `[]` after STOP | [hooks.test.ts](../tests/hooks.test.ts): after STOP every answer is an empty list |  | Pass |
| Message: `[]` while a person has the chat | [hooks.test.ts](../tests/hooks.test.ts): while a person has taken over |  | Pass |
| Message: `[]` after a second abusive message | [hooks.test.ts](../tests/hooks.test.ts): a second abusive message | New | Pass |
| Message: a lost TMS answer | [hooks.test.ts](../tests/hooks.test.ts): a lost TMS response makes one booking |  | Pass |
| Message: the TMS keeps failing, 200 and "noted" | [hooks.test.ts](../tests/hooks.test.ts): a TMS that keeps failing is not an error |  | Pass |
| Both: 404 when the flag is off | [hooks.test.ts](../tests/hooks.test.ts): S13: both hooks return 404 | New: missing | Pass |
| Both: 10 chats at the same time | [hooks.test.ts](../tests/hooks.test.ts): all are booked once, no window has more than 28 calls |  | Pass |

## What failed and was fixed

- **R12.** Due retries ran one at a time for all TMS keys, so three retries on a paused key held another key's retry back for about 100 s instead of 30 s. Each key now has its own line, and reminders have theirs.
- **R13.** A change of mind while a write was unclear went to a person, but the new day and slot were not in the draft the person sees.
- **R16, R17.** Nothing checked the time again before the write, so a "yes" at 23:59:58 booked the evening that was already over. Such a booking is now never sent, and the customer gets the next open slot as an offer.
- **R22.** STOP sent the opt-out at once, and the TMS then refused the booking the customer had accepted. An open write now gets one last try with its own key, 10 s at most, before the opt-out.
- **S13.** Without `EVAL_HOOKS_ENABLED` the app did not start. Missing now means off.

## Limits to know

- 28 calls in 61 s is less than 40 chats need. When 40 chats start in the same second on one key, 28 start and 12 get 502 `tms_unavailable` after 55 s; a later try works. When 40 customers say "yes" in the same second, 28 hear "booked" at once and 12 hear "noted" first and "booked" within minutes.
- S1 plays the pack only where `data/pack` exists, so not in CI. The known gap of section 7.3, an address wording the detector does not know, stays.
- R7, R11 to R13, R16 to R18 and R20 to R22 use the real waits on a test clock ([timed-app.ts](../tests/timed-app.ts)), against the fake TMS, not the sandbox.
