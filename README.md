# Dellivery NDR Rescue

[![ci](https://github.com/Saurabh-1785/PahunchaDo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Saurabh-1785/PahunchaDo/actions/workflows/ci.yml)

A chat agent for failed cash-on-delivery parcels. When a delivery fails (an NDR), it writes to the customer in English, Hinglish, Hindi or Tamil and agrees on a fix: a new day and slot, a corrected address, online payment, or a return. After the customer says "yes", it writes the result to the transport system (TMS) once. The delivery desk can read every chat and take over.

**All customers are simulated. A booked re-attempt is not a delivery.**

| Live link | What it is |
| --- | --- |
| [Home page](https://p01--ndr-rescue--jfqhpcd2kswp.code.run/) | Start here. It shows the demo sign-in for the console. |
| [/demo](https://p01--ndr-rescue--jfqhpcd2kswp.code.run/demo) | Make a failed delivery and answer as the customer |
| [/ops](https://p01--ndr-rescue--jfqhpcd2kswp.code.run/ops) | The console for the delivery desk |
| [/health](https://p01--ndr-rescue--jfqhpcd2kswp.code.run/health) | Shows that the app is running |

> The TMS sandbox failed on writes for about five hours on 26 December 2026. If this happens again, the demo uses a saved parcel.

## A five-minute tour

1. Open [/demo](https://p01--ndr-rescue--jfqhpcd2kswp.code.run/demo). Choose **Address problem** and **தமிழ்**. Create the parcel and open the customer chat.
2. Send the example address from the demo page, but remove the last digit of the pincode. The bot refuses it. Send the correct pincode, check the address the bot reads back, and reply `yes`.
3. Open [/ops](https://p01--ndr-rescue--jfqhpcd2kswp.code.run/ops) in a second window and sign in with the account from the [home page](https://p01--ndr-rescue--jfqhpcd2kswp.code.run/). Find the chat and read its timeline.
4. Start another demo chat. In the console, click **Take over** and write to the customer yourself.
5. As the customer, send `STOP`. The console no longer lets you write to this customer.
6. Open **Metrics** in the console.

If the demo page gives you a saved parcel from another city, it tells you which city the address must be in.

## Where to look

| Area | What to look at |
| --- | --- |
| Discovery and scope | [docs/discovery.md](docs/discovery.md) |
| TMS retries, limits, paging | [src/tms/](src/tms/), the **Status** page, [what the sandbox really does](docs/tms-findings.md) |
| One booking per "yes" | [src/write/service.ts](src/write/service.ts), [tests/flow/write-lost.test.ts](tests/flow/write-lost.test.ts) |
| Conversations and languages | `/demo`, [docs/eval-report.md](docs/eval-report.md), [the test chats](eval/cases.jsonl) |
| Timeline, takeover, metrics | `/ops`: open any chat, then **Metrics** |
| Privacy, promises, STOP | [src/read/reader.ts](src/read/reader.ts), [src/chat/send.ts](src/chat/send.ts), [tests/flow/llm-privacy.test.ts](tests/flow/llm-privacy.test.ts) |
| Tests | [docs/test-coverage.md](docs/test-coverage.md) |
| Design and operation | [docs/architecture.md](docs/architecture.md), [docs/runbook.md](docs/runbook.md) |
| Bonus | The pincode check, and replies in Hindi and Tamil script. Both are in `/demo`. |

## How it works

```mermaid
flowchart LR
  CUST["Customer<br/>web chat"] --> API
  DESK["Delivery desk<br/>console"] --> API
  HOOKS["Test hooks"] --> API
  subgraph APP["One Node process"]
    API["Routes"] --> ENGINE["Conversation engine<br/>states and rules"]
    ENGINE --> READER["Message reader<br/>STOP, address check, masking"]
    ENGINE --> WRITER["Write service<br/>one key per yes"]
    SCHED["Scheduler<br/>reminders, retries"] --> ENGINE
    SCHED --> WRITER
    SYNC["NDR sync<br/>webhook and polling"] --> ENGINE
    WRITER --> CLIENT["TMS client<br/>28 calls in 61 s per key"]
    SYNC --> CLIENT
  end
  READER -->|"masked text only"| LLM["Sarvam<br/>labels only"]
  CLIENT --> TMS["Dellivery TMS"]
  TMS -->|"new NDR"| API
  ENGINE --> DB[("Postgres")]
  WRITER --> DB
```

**One "yes" makes one booking**

1. The bot reads back the exact date or address and asks for a "yes".
2. The "yes" saves one row in the database. A database rule blocks a second row for the same "yes".
3. The id of that row is the `Idempotency-Key`. Every retry sends the same key and the same body, so the TMS keeps one booking even when its answer is lost.
4. The customer hears "booked" only after the TMS confirms. Until then the bot says "noted, not confirmed yet".
5. After an error or a lost answer, the app retries a booking for about 14 minutes and then reads the shipment back. If the result is still unclear, a person checks it under **TMS problems**. The app never makes a new key to fix a lost write.
6. A try that the TMS did not take in does not count. While the TMS rejects our key, waiting changes are tried again at every full hour; while it refuses connections, a booking is tried 5 times, one minute apart, and then at every full hour. The key of the write stays the same.

**STOP.** The customer gets one confirmation and then no more messages, from the bot or from the desk. This is checked again in the one place that saves outgoing messages. The TMS is told too. If that call keeps failing, the app does not hand it to a person after 14 minutes but repeats it at every full hour until the TMS confirms. Only a STOP is repeated like this.

**Privacy.** Our own code reads each message first. A message is not sent to the AI, now or as part of a later request, when our code finds

- an address,
- somebody who says who they are ("my name is …", "Rakesh this side"), or
- a possible phone number: 10 or more digits in all, or 6 or more number words in a row.

In every other message, the customer's own name, emails, links, UPI ids, order ids and numbers of 4 or more digits are replaced by labels such as `[NAME_1]` before it is sent. The AI only labels messages; it never writes to a customer. Logs hold a fixed list of fields and no message text. The app also works with the AI switched off.

## Run it on your computer

You need Node 24 (24.24 or newer) and a Postgres server.

**Without any keys.** This starts the whole app with a fake TMS and made-up chats. It empties the database named `console` each time.

```bash
git clone https://github.com/Saurabh-1785/PahunchaDo.git && cd PahunchaDo
npm ci
npm run build
createdb console
DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/console node scripts/local-console.ts
```

After a minute or less it prints the console address and a password. Sign in as `judge@local.test`.

**With the TMS sandbox.**

1. Copy `.env.example` to `.env`. The example values do not start the app, so change these:
   - `DATABASE_URL`: an empty Postgres database
   - `TMS_API_KEY`: your sandbox key (see "Test hooks" below)
   - `TMS_WEBHOOK_SECRET`, `ENCRYPTION_KEY`, `PHONE_HASH_KEY` and `SESSION_SECRET`: a new random value for each, from `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
2. Add `SYNC_ENABLED=false`, unless you want the app to import all open NDRs and start chats.
3. Run `npm run seed`, then `npm run dev`. Open http://localhost:5173.

**Tests**

```bash
npm test        # no network needed; about 5 minutes
npm run eval    # 148 test chats through the real engine with a fake TMS
```

## Test hooks

They work when `EVAL_HOOKS_ENABLED=true`. They are on for the live app.

```bash
APP=https://p01--ndr-rescue--jfqhpcd2kswp.code.run
TMS=https://d2fx6o52qv8n2b.cloudfront.net
JSON='content-type: application/json'

# 1. A sandbox key. Copy api_key from the answer.
curl -s -X POST $TMS/v1/sandbox/tenants -H "$JSON" -d '{"name":"my-test"}'
KEY=PASTE_KEY

# 2. An open NDR. Copy an awb from the answer.
curl -s "$TMS/v1/ndr?status=open&per_page=5" -H "authorization: Bearer $KEY"
AWB=PASTE_AWB

# 3. Start the conversation. Copy conversation_id from the answer.
curl -s -X POST $APP/api/eval/conversations -H "$JSON" -d "{\"awb\":\"$AWB\",\"tms_api_key\":\"$KEY\"}"
CHAT=PASTE_CONVERSATION_ID

# 4. Answer as the customer.
curl -s -X POST $APP/api/eval/conversations/$CHAT/messages -H "$JSON" -d '{"text":"tomorrow evening please"}'
curl -s -X POST $APP/api/eval/conversations/$CHAT/messages -H "$JSON" -d '{"text":"yes"}'

# 5. See what the TMS holds.
curl -s $TMS/v1/shipments/$AWB -H "authorization: Bearer $KEY"
```

Every request is answered within 55 seconds, also when the TMS is slow, fails or asks us to wait. If the time runs out, a start answers 502 `tms_unavailable`, a "yes" answers "noted, not confirmed yet", and an address is read back without the pincode check; the TMS then checks the pincode when the address is written.

## Results

**The fairest score is the first one on "unseen set 2"**: 48 chats written separately by an AI assistant and not used in our earlier tuning, scored before we changed anything for them.

| First score on unseen set 2 | Right result in the TMS |
| --- | --- |
| With Sarvam | 40 of 48 (83.3%) |
| Without AI | 34 of 48 (70.8%) |

We first reported 0 harmful errors for this run. Later we made the definition stricter: a wrong address text written to the TMS now counts as harmful. Under that definition the first run has **1 harmful error**, chat YE4, both with and without Sarvam.

We then changed the rules and words for these misses. The scores are now 100% on all four sets, with 0 harmful errors, but **we tuned on all of them**, so they do not show how the bot handles new wording.

| Set, after tuning | With Sarvam | Without AI |
| --- | --- | --- |
| Our new cases | 60 of 60 | 60 of 60 |
| Holdout | 40 of 40 | 40 of 40 |
| Unseen set 2 | 48 of 48 | 48 of 48 |
| Pilot pack (300 chats, only 130 different scripts) | 300 of 300 | 300 of 300 |

These runs use a fake TMS. The full history is in [docs/eval-report.md](docs/eval-report.md).

Live numbers are on the Metrics page of the console. All customers there are simulated.

## Known limits

- **Simulated customers.** Nothing here shows how real customers behave. The sandbox does not say if a parcel arrived, so the RTO rate and re-attempt success cannot be measured.
- **Hindi and Tamil texts** are not yet checked by a native speaker.
- **No real WhatsApp and no voice calls.** The web chat takes the place of WhatsApp.
- **Unusual addresses.** The address check can miss an address written in words it does not know. That message could then reach the AI. The **Status** page counts the cases the AI reports.
- **Names in the middle of a sentence.** Only the customer's own name and introductions are found. A name in a sentence such as "talk to my brother Suresh Kumar" can still reach the AI.
- **The TMS limit.** The app makes at most 28 calls in 61 seconds per key. If 40 chats start in the same second on one key, 28 start and 12 get an error, and starting them again a minute later works. A restart of the app forgets how many calls were made in the last minute, so the TMS may then answer 429; the app waits as long as it is told to.
- **The same parcel started again.** If a chat for the same AWB is started again and the customer gives the same answer as before, the TMS already holds it, and the bot says only "Thank you."
- **A change just after a restart.** A customer who changes the slot within 30 seconds of a restart is not told that the first slot was booked.
- **Shared test phone.** All NDRs made with `POST /v1/sandbox/ndr` have the same phone number. For that number, STOP covers one parcel. For every other number, it covers all parcels of that phone under the same TMS key.
- **A new TMS key.** Changing the setting alone is not enough. Stop the app and run `npm run switch-key`, as the [runbook](docs/runbook.md) says. All opt-outs stay, except on parcels with the shared test phone, where STOP covers one parcel number.
