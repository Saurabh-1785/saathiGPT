# Architecture

The app is one Node process and one Postgres database. It serves the customer chat, the console, the demo page and the test hooks. It calls two outside services: the TMS and, when switched on, Sarvam. The [README](README.md#how-it-works) has the diagram.

## The parts

| Part | Job |
| --- | --- |
| `src/sync/` | Finds new NDRs by webhook and by a poll every 10 minutes, and saves each one once |
| `src/chat/` | The conversation: states, proposals, the fixed texts and the reminder. `engine.ts` is the only file that changes the state of a chat. |
| `src/read/` | Turns one message into facts: STOP, address, day, slot, yes or no |
| `src/llm/` | Asks Sarvam to label a masked message that our own reader does not understand |
| `src/rules/` | Dates, slots, pincodes, brand settings and forbidden promises |
| `src/write/` | Sends each accepted change to the TMS. Nothing else calls the TMS write endpoints. |
| `src/tms/` | All TMS calls: the limit per key, retries for reads, paging and the read-back |
| `src/scheduler.ts` | One timer for reminders, hand-offs and retries |
| `src/routes/`, `web/` | The API and the pages |

## From a failed delivery to a booking

1. The webhook gives only a hint. The app takes the parcel number from it and reads the NDR from the TMS. The poll finds what the webhook missed.
2. A pilot brand's customer gets a first message that fits the failure reason. A customer who said STOP gets none.
3. Each reply is read in a fixed order: STOP, then the address check, then our own rules, and Sarvam last. A message with an address never goes to Sarvam.
4. The engine collects what is missing, checks dates and pincodes, and reads the result back.
5. A "yes" saves the accepted proposal and one row in `tms_writes` in the same transaction.
6. The write service sends the row. The customer hears "booked" after the TMS confirms.
7. With no reply, the bot sends one reminder after 60 minutes. After 60 more minutes the chat goes to the desk. A brand can change both times.

## Why a lost answer cannot book twice

- The row id is the `Idempotency-Key`. Every retry sends the same key and the same body, and the TMS answers a repeated key with the first result. We checked this in the sandbox, also after 57 minutes.
- The database allows one row per "yes" and one unclear change per parcel. A lock per parcel keeps two app copies from sending at the same time.
- Within a request there are up to 5 tries, then a read-back. After that come 5 more tries in the background, over about 14 minutes, and a last read-back. Then a person decides.
- An opt-out is the exception: it is repeated at every full hour until the TMS confirms it, because a second one does no harm.

## Safety

- **Personal data.** The Sarvam client accepts only text from the masker, and the type checker enforces this. Phone numbers are stored encrypted. The logger writes a fixed list of fields.
- **Promises.** Sarvam returns labels, never text for a customer. Bot texts come from `src/chat/templates.ts`. Texts typed by the desk are checked for promises of money.
- **STOP.** `src/chat/send.ts` is the only place that saves an outgoing message. It checks the opt-out in the same transaction.

## Staying inside the free plans

Nothing asks the database on a timer. Open pages ask for a version number that is kept in memory, and `/health` does not use the database, so Neon can sleep. Sarvam has a limit of ₹10 a day. Above it, or when Sarvam fails, our own reader does the work.

What the TMS really does is in [tms-findings.md](docs/tms-findings.md). What to do when something breaks is in [runbook.md](docs/runbook.md).

## Decisions changed

**23 December. Change policy after a booking.** The sandbox replaces a booking with a second re-attempt, and an address with a second address, so both are automatic.
An RTO after a booking is automatic; anything after an RTO is automatic for 30 minutes and then goes to a person, because the TMS lets a re-attempt undo an RTO without a check.

**23 December. 409 OPTED_OUT.** The TMS refuses every write after an opt-out with 409 OPTED_OUT, so it is final, not "unknown": the write is rejected and the opt-out is saved on our side.
After an unclear try the shipment is read back first; for an `opt_out` write the 409 means the goal is reached, so it is confirmed.

**23 December. Polling.** The TMS lists NDRs oldest first and appends new ones, so a poll reads from the last page backwards until a page is fully known.
All pages are read before anything is saved, oldest first, and a full read runs every 6 hours as a safety net.

**23 December. Pilot brands.** `PILOT_BRANDS` is boAt, Mamaearth and Wakefit, because every NDR the sandbox creates is Wakefit.
`MAX_AUTO_OPEN` limits only the first import; an NDR that arrives later is always contacted.

**23 December. Sandbox NDRs are never retried.** `POST /v1/sandbox/ndr` ignores the Idempotency-Key, so a retry could create a second NDR.
The demo page makes one call and shows an error if it fails.

**23 December. Opt-out per phone, with one exception.** STOP covers the person, so `phone_hash` is an HMAC of the 10 digits and every shipment with that phone gets its own `opt_out` write.
The one phone that every sandbox NDR shares is listed in `SHARED_TEST_PHONES`; for it the hash covers the phone and the AWB, so one test STOP does not silence other test customers.

**23 December. Our own messages in the LLM history.** Section 7.2 asks for masked "us:" lines, but our texts hold the city, the name, the pincode and the address read-back, which 7.2 also says are never sent.
So each "us:" line is only the template key, such as `[ask.day_slot]`; customer lines stay masked, and an address message is `[ADDRESS MESSAGE]`.

**23 December. A new request while a confirmation is open.** A refusal drops the proposal's delivery goals, and a delivery request drops its return; a change of day or slot keeps the other goals, so "make it evening" to online payment plus Thursday morning keeps the online payment.
Sarvam's opt_out opts out only as its only intent with high confidence; next to any other intent, or with low confidence, the bot asks once.

**23 December. A test-hook key is saved only after the TMS accepts it.** Section 3.7 creates the tenant before the NDR lookup; we look up first, with an in-memory limiter per key hash, and save the tenant after a good answer.
A wrong key then leaves no row, and the limiter of a refused key is dropped, so random keys cannot fill memory or the table.

**23 December. Two brand names with the same key.** The brand key is made from the TMS name, so "Zen Home" and "zen-home" both give `zen-home`; the second gets the key plus 6 characters of a hash of its name.
Judges may use any brand, and before this a clash made the start fail with 500.

**24 December. Background retries need a count.** Section 4 has no field for which background try a write is on, so migration 0002 adds `tms_writes.background_tries`; after 5 the final read-back runs.
Every open write always has `next_attempt_at` (a `sending` row gets +30 s), so the scheduler of any app copy finds it, and a copy claims a row before it sends it.

**24 December. Two app copies during a deploy.** Each copy loads the due lists at start and once more 30 s later, to catch what the old copy left during its last 10 seconds.
A reminder is sent only after the conversation row is locked and checked again, so two copies send one reminder. A refusal that arrives in `write_pending` goes to a person (section 5.2 has no row back to `collecting` from there).

**24 December. Chat and demo pages: React and Tailwind, with four added packages.** Section 2.4 lacks react-dom and the Tailwind Vite plugin, so the owner approved react-dom, @tailwindcss/vite and the two React type packages (types only).
Three Vite entries (home and console, chat, demo); the chat page is 74 KB gzip, and `npm run build` fails above 100 KB or if the chat page loads the console entry.

**24 December. Two fields added to the chat API (section 9.4).** `GET /api/chat/{token}` also answers `writer` (`bot` or `team`), so the header changes after a takeover even before the team writes.
The customer's own messages carry their `client_msg_id`, so the page matches a "sending" or "not sent" bubble to the saved message and never shows it twice.

**24 December. New messages from memory.** The 3-second check is answered from `src/live.ts`, the highest seq this app saved or read for each chat, so an open chat never keeps Neon awake.
A seq is noted after its message is saved; a check that is behind asks the database, and the answer's `last_seq` is never past what the database returned.

**24 December. One NDR at a time in the sync.** The webhook, the poll and the demo page pass each NDR id through one in-memory queue, so they never race on the same NDR; the demo page reuses a chat the webhook already started.
The opt-out gate of section 3.1 makes no conversation row at all, so the shipment shows in "Not contacted".

**24 December. A saved NDR with no first message is not lost.** The first job after a start, and the 6-hour full read, contact every open NDR with no chat that passes the gates; `ndrs.first_import` (migration 0003) marks the ones MAX_AUTO_OPEN still limits.
At start each one is read from the TMS first, and in the full read it must be in the list just read; an NDR the TMS closed is saved as closed and never contacted.

**24 December. City names in Hindi and Tamil.** `{city}` in a Hindi or Tamil text uses the address detector's own city list (`CITY_NAMES` in `src/read/words.ts`), and English for a city it does not know.
The TMS bodies keep the TMS city in English.

**24 December. The eval report.** `npm run eval` replaces `docs/eval-report.md` only after a full run, with the model and LLM_MODEL=off on every set including the pack; any other run is saved in `eval/results/`.

**24 December. Sandbox check 12.** The webhook body is `{event, data}` with the whole NDR, AWB at `data.awb`, unsigned, sent once about a second after the NDR; there is no route to remove a webhook.
`GET /api/webhooks/tms/{secret}/recent` shows the field names of the last 20 calls, never values, because the host's logs are not open to us; the lookup did not change.

**24 December. Ops writes from any state.** Section 5.2, row 32, starts an ops write only from `needs_human`, but a person can take over in any state, so `writing` is allowed from every state a person can hold.
After an ops write the state follows the write (`resolved`, `write_pending`, or `needs_human` when it fails) and the bot says nothing.

**24 December. Ops can never cancel a customer's write.** While any write of the shipment is open or unclear, an ops action gets 409 `write_in_progress`, also where section 5.6 would cancel a queued write.
A re-attempt or RTO over a confirmed booking without `"replace": true` is 409 `wrong_state`; the change policy does not limit a person.

**24 December. Hand-back.** The state is `write_pending` for an open write, then `resolved` for a confirmed one, else `collecting` with an empty draft; no message and no timer, so no reminder either.
If a write is still open at the hand-back, the customer hears its result later (section 5.2, row 23).

**24 December. Who may act in a chat.** Only the person who took it over can write in it or act; another user gets 403 with the name, and an admin may hand back or close it.
Closing gives the chat back to the bot, so a later real request is answered (row 36).

**24 December. Takeover on the chat page.** `GET /api/chat/{token}/messages` also answers `writer`, from memory (`src/live.ts`), so the header changes within 3 seconds with no new message and no query.

**24 December. Full phone numbers.** Every new NDR saves the phone encrypted; older shipments read it from the TMS at the first "Show phone". `ops_users.phone_access` (migration 0004) is off for the judges' account.
`GET .../phone` also needs the `X-Requested-With` header, because it writes a `phone_viewed` event.

**24 December. The visitor's address.** The login, `/demo` and test-hook limits count the last `X-Forwarded-For` entry, the one Northflank adds (its docs: existing entries are kept, the connecting address goes at the end). `TRUSTED_PROXY_HOPS` is 1; "trust all" let a forged address reset every limit.
Fastify 5.12 ignores a plain number for `trustProxy`, so the hop count is a small function. `npm run check-client-ip` tests a running app; run it again after a move to another host.

**24 December. Page headers.** Every answer has the Content-Security-Policy and `nosniff` of section 11.7 (`src/routes/headers.ts`): scripts only from our own files, no framing.
Only `/` and `/ops` may add inline styles, because shadcn/ui dialogs and menus do; scripts are never inline anywhere.

**25 December. The console's version number.** Every committed insert, update or transaction of the app raises one number in memory (`watchChanges` in `src/db/client.ts`), so no service can forget to.
`GET /api/ops/version` also carries the sync status and the red banners, all from memory; the "needs a person" count is read once per version, so an idle or hidden console sends no query.

**25 December. "Needs a person" is every chat the bot is silent in.** That is `needs_human`, plus any chat a person holds that is not closed or opted out, so a customer can never wait unseen in a chat somebody took over and left.
Waiting counts from the hand-off (`conversations.handed_off_at`, migration 0005), after a team reply from the customer's next message, and not at all while the team wrote last.

**25 December. Timeline events that were missing.** The engine now also saves `handed_to_ops`, `customer_declined`, `conversation_closed` for abuse and `conversation_reopened` (section 4.5); older chats do not have them.
`reminder_sent` and the bot's `proposal_made` stay out, because the `message_sent` line with its template key already says the same.

**25 December. One endpoint added to section 9.7.** `GET /api/ops/conversations/{id}/pincode/{pincode}` lets the address form check the pincode when the field loses focus (section 10.4), with the same rules as the action.
Only the reading endpoints that the list and the chat need exist so far: `version`, `conversations`, `conversations/{id}`, `shipments/{id}/timeline` and `brands`.

**25 December. The console has no component library.** shadcn/ui needs packages that section 2.4 does not list; native controls and Tailwind are enough, and react-query is the only addition to the page.
The approved replies leave out every `done.*` text, because only a confirmed write may send those (section 11.3).

**25 December. Take over during a write.** Every button that changes the shipment waits while a TMS write is open, but Take over, Hand back and Send stay, because section 3.5, step 5, lets a person step in then.
`scripts/local-console.ts` starts the app on a local Postgres with the fake TMS and chats in every state, to look at the console.

**25 December. The metrics query.** `src/db/metrics.sql` is the query of section 10.7, unchanged; `npm run build` copies it next to the bundle.
It returns neither the prepaid and address split nor how writes were confirmed, which 10.7 also asks for, so `metricsSplits` reads those over the same chats. The answer is kept in memory per filter until the version changes.

**25 December. One parcel counts once.** Several chats of one NDR count as one: the newest with an outcome, or the newest if none has one, so a re-run never doubles a parcel or hides a rescue (the owner's decision, section 10.7).
Messages, LLM cost and confirmed writes add up all chats of the NDR, superseded ones included, because all of them were sent.

**25 December. Leaving a chat with nothing done.** In a real takeover a person promised Monday and booked nothing. Hand back and Close chat now ask first when the TMS has confirmed no change since the takeover, and the reply box says that a message books nothing.
Only the page asks; the endpoints did not change. A write that is still open counts as nothing confirmed.

**25 December. The outcome of a STOP.** `outcome = 'opted_out'` was never saved, so Opt-out % would always be 0; it is now saved at the STOP, but a booking the TMS confirmed before it keeps its own outcome, because the booking stays.
A chat that starts opted out gets no message, so it has no first message time and does not count as contacted. Migration 0006 brings older chats in line.

**25 December. Settled by a person.** "It is not in the TMS" makes the write `rejected`, the same status as a refusal; the page tells them apart by the timeline event with the person's name.
`GET /api/ops/writes` holds the whole write id, because settling needs it; the page shows only the last 8 characters.

**25 December. The home page shows the demo sign-in.** `GET /api/home` reads `DEMO_EMAIL` and `DEMO_PASSWORD` from the environment, so both must also be set on the live app; without them the page says "Not set on this server".
It is public on purpose, for an account that cannot see phone numbers or change settings, and it never shows the account named in `ADMIN_EMAIL`.

**25 December. Not contacted.** The list holds our own shipments whose newest NDR is open and never had a chat; an NDR the TMS closed needs nobody.
Next to the three reasons of section 10.5 there is a fourth, "Waiting for the next check", for one that passes every gate, such as after its brand was switched on.

**25 December. Status.** Every number but two comes from memory and starts again with the app; the address leaks are counted from the timeline (`possible_address_leak` in `message_read`), so a deploy does not lose them.
The page reloads with the version like every other page and has a Refresh button, because calls and pauses pass without a change.

**25 December. One text for the opening.** `src/chat/opening.ts` makes the first message for the engine and for the preview on the Brands page, so the preview is always what the customer gets.
The chat page's own words moved to `src/chat/page-text.ts`, so customers do not download the console's templates.

**25 December. "Are you a bot?" (section 11.6).** `src/read/bot-question.ts` finds the question right after STOP and cuts it out; the rest is read as if sent alone, and the answer goes in front of the reply, so there is one question. "robot" counts only next to "you" or at the end of a question about "this", because a robot can be the parcel.
A yes beside it confirms nothing: the confirmation is asked again, because "haan bot ho kya" is not a clear yes (rule 6). In a chat that waits for the team or is closed, the bot stays as quiet as for any other message.

**25 December. A booking is checked again just before it is sent (section 8.2).** If its slot has closed by then, it is not sent: the write is `rejected` with our own code `DATE_PASSED`, and the customer gets `confirm.slot_passed` with the next open slot.
A booking that may already be in the TMS is still retried with its key, because only that can tell us if it is there.

**25 December. One last try before an opt-out (section 3.6, step 3).** An open write of the shipment is sent once more with its own key and read back, at most 10 s in all (`sendOptOuts`); then the opt-out goes out, whatever came of it.
The STOP confirmation is saved before that, so nothing else can be sent in between.

**25 December. Each TMS key has its own line in the scheduler.** Due writes of one key run one after the other, but keys do not wait for each other, and reminders have a line of their own.
Before, a key paused by a 429 held back the retries of every other key.

**25 December. `EVAL_HOOKS_ENABLED` may be missing.** That means off, as section 9.2 says; before, the app did not start.
It must still be `true` on the live app, and `npm run smoke` finds out if it is not.

**25 December. A request is never part of the address (section 7.4, step 1).** `src/read/clauses.ts` splits the message at commas, full stops, new lines and the pincode, and takes the words that ask for a delivery, name a day or time, thank, greet or instruct the courier out of the address. Beside an address, only those words are read for a day and time, so "Sunday Market Road" is no Sunday.
A new line now counts as a comma in the reader; before, it was only a space.

**25 December. A doubtful address word is asked about, not guessed (section 8.5).** "evening Rose Villa" or "Koramangala come today" can be read two ways, so just before the proposal `addressStep` drops that part and asks for it again. If the customer writes the word again, it is part of the name, so nobody is asked twice about one word.
Known names such as "Evening Star", "Sunday Market" and "Kal Bhairav" are not asked about; a new name of this kind costs the customer one extra question.

**25 December. A refused time or day is never a wish (section 8.2).** `src/read/negation.ts` takes "raat ko mat aana", "don't come in the evening" and "kal nahi" out of the message before the day and time are read, and `rejected` in the result takes the same time back from the draft, so a "yes, but not at night" books nothing. Sarvam's answer cannot bring it back.
"kal subah nahi, shaam ko" refuses only that time, so tomorrow stays; "kal subah mat aana" alone gives no day, and the bot asks. "Don't come before 6" is also only refused, not turned into "after 6".

**25 December. Simulated customers come from `npm run fill-demo`, not from `npm run eval -- --live` (section 16.6).** 40 of the 300 pack samples, chosen by a shuffle with a fixed seed, play through the real engine and TMS on open NDRs of the pilot brands, saved as `demo`; one that nothing fits is skipped, not replaced. `app_settings.fill_demo` remembers which NDR each sample got, so a second run goes on where the first stopped.
It uses at most 14 TMS calls in 61 seconds, because the live app shares the key. It never calls `ready()`, which would also run the live app's reminders; so the live app learns of the new chats' reminders only at its next start.

**25 December. What a purge keeps.** `npm run purge` deletes the chats of one kind with all their rows, and with `--kind eval` the judges' tenants. The append-only trigger of the timeline is off only inside that transaction.
In our own tenant the shipment and its NDR stay, because the TMS still lists them and the sync would import them again; the NDR is closed on our side, so nobody is contacted twice, and an opt-out stays, because STOP is final.

**26 December. The demo page tries 3 times to make a test NDR, then uses a saved one (section 9.5 said: send once, never retry).** The TMS answered 500 to every `POST /v1/sandbox/ndr` that day. A 5xx, a timeout or a network error is tried again; a 400, 401, 403 or 429 is not, and never leads to a saved parcel. A try whose answer was lost can leave one extra test NDR in the sandbox, which the sync may then contact like any new NDR; it is never a booking.
The saved parcel is claimed in `ndrs.demo_claimed_at` under a lock, so two visitors never share one and the limit of 60 a day survives a restart. For 5 minutes after a failure the page skips the TMS call.

**26 December. An opt-out is never given up (section 5.4).** The TMS answered 500 to our writes on 26 December. After the 5 background tries an `opt_out` write stays `unknown` and is sent once an hour with the same key until the TMS confirms it, also after a restart; every other kind still goes to a person.
A refused connection counts as a try for it, one that an older version gave up is tried again at the next start, and a clear refusal (400, 404, 422) still ends it.

**26 December. An error can name the field (section 9.1).** A 400, 422 `invalid_date`, `invalid_pincode` or `blocked_text` also carries `error.fields`, one text per wrong field, and the page shows it at that field; the test hooks keep the exact shape of 9.1.
The chat page puts a message that is too long back in the box and says so.

**26 December. Digits in the demo name (section 9.5).** `src/rules/demo-name.ts` allows letters and up to 5 digits, so no phone number or pincode is saved as a name; the page and the server share it.
The masker leaves a name part without letters alone, so "Test Customer 10" does not hide the 10 of "kal 10 baje" from the LLM.

**26 December. Another TMS key for our own tenant.** `npm run switch-key` changes the key in the same tenant row, so opt-outs stay; open writes go to a person, because nobody can tell if the old key sent them. Open NDRs with no chat are deleted and imported again, so nothing of the old key is left for the demo or the sync to stumble over.
The new key can list the same people under other parcel numbers, so `oldCustomerNdrs` holds back the first message for a phone we dealt with before the switch (`app_settings.tms_key_switched_at`), unless the delivery failed after it.

**26 December. Digits and introductions (sections 7.1 and 7.5).** Digits of every script become 0-9 before anything is masked, for Sarvam, the logs and the console, so the console shows "२८" as "28".
A message that says who somebody is ("my name is", "मैं ... बोल रही हूँ") is read by our own reader only, and stands as `[INTRODUCTION]` in the history Sarvam gets, because a name in another script or of another person cannot be found from the shipment.

**26 December. Place words that only block Sarvam (section 7.3).** Words such as गाँव, जिला, मंज़िल, மாடி and gaon keep a message from Sarvam (`mayHoldAddress`), but the address detector and `isNewAddress` do not know them.
So "I am in the village, send it after 3 days" is still only a request for a day.

**26 December. The confirmed address is the written address (section 8.6 said: cut to 120 characters).** The house line and landmark lose links and control characters once, before the draft, and the same text is shown and written.
A part over 200 characters goes to a person with the whole text; nothing is cut. Item, brand, name and city are still cut at 120.

**26 December. Desk promises (section 8.6).** The check on texts typed by the desk also uses the reader's own list of money requests, and the same promises in other words: "money back", "10 percent off", "no delivery charge", a waived fee.
It would rather stop a harmless text such as "we cannot give your money back"; the approved reply says that.

**26 December. Long outages wait for the full hour (sections 5.3 and 5.4 said: `next_attempt_at = now()`, then retries as usual).** After a 401 or 403 every write of that key, and every hourly opt-out, is due at the next full hour in India, so they wake the database together. After a refused connection a write is tried 5 times, one minute apart, and then at every full hour too; that count is only in memory, so a restart may begin it again.
Such a repeated try adds no timeline row, and a rejected key is saved once, because the sync meets it every 10 minutes.

**26 December. What the test hooks and the chat page take (section 9.1 said: 4 KB).** On both message routes the body may be 16 KB, because 2,000 Hindi or Tamil letters are up to 12 KB of JSON. In the test hooks a NUL, half a character pair, or a key that no HTTP header can carry is a 400.
Every TMS read, the pincode check included, now ends by the deadline of the request, and a hook keeps the last second of its 55 for saving.

**26 December. Possible phone numbers and more introductions stay with our own reader (sections 7.1 and 7.5).** `src/read/phone-number.ts` finds 10 digits in all, or 6 number words in a row, and such a message stands as `[NUMBER MESSAGE]` in the history Sarvam gets.
"Rakesh this side", "myself Rakesh", "Rakesh here" and "i am rakesh gupta" count as introductions; a list of ordinary words keeps "i am busy" and "nobody here" out, and a word missing there only means that Sarvam does not see that message.

## Known limits

- **28 TMS calls in 61 seconds per key.** The TMS allows 30 in 60 seconds, and we stay below it. Every start of a chat, booking, pincode check and read-back is one call, and all chats on one key share the 28. Different keys do not share.
- **40 chats that start in the same second on one key.** The first 28 start. The other 12 cannot be looked up within their 55 seconds and get 502 `tms_unavailable`; starting them again a minute later works. A "yes" from the 28 finds the limit used up, so those customers first hear "noted, not confirmed yet" and get "booked" within minutes. Nothing is lost or booked twice (test R11 in `docs/test-coverage.md`).
- **40 customers who say "yes" in the same second on one key.** 28 hear "booked" at once, 12 hear "noted" first and "booked" within minutes.
- **Address words nobody listed.** A request in words the reader does not know, in a clause of its own, can still end up in the address. The customer sees the address before saying yes.
