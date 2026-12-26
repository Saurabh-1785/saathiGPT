# Runbook

**First, always:** open [/health](https://p01--ndr-rescue--jfqhpcd2kswp.code.run/health), then sign in to `/ops` and read the red bars at the top and the **Status** page. `/health` never uses the database, so it can say `ok` while the database is down.

**Never** send a booking to the TMS by hand with a new key to fix a late one. That is how a parcel gets booked twice.

## The app is down

1. If `/health` does not answer, open the service in Northflank and read the log.
2. `Bad environment variables` in the log: the lines below it name the wrong settings. Correct them and restart.
3. If the trouble began with a deploy, roll back (see below). Open writes and reminders are in the database and continue after the start.

## The TMS is failing

- **You see:** customers get "noted, not confirmed yet"; **TMS problems** shows rows under "Retrying"; after 30 minutes without a successful sync there is a red bar.
- **The app does this alone:** it retries a booking for about 14 minutes with the same key, then reads the shipment back. What is still unclear goes to a person. Only a STOP is repeated after that, at every full hour, until the TMS confirms it. While the TMS refuses connections, nothing is sent, so a booking is tried 5 times, one minute apart, and then at every full hour. It goes to a person when its slot closes meanwhile.
- **You do:** wait and tell the TMS team. Later, go through "Needs checking" (see "A write is unclear").

## The demo cannot make a parcel

- After 3 failed tries the demo uses a saved parcel, and for the next 5 minutes it does not ask the TMS. **Status**, card "Demo page", shows the last failure and how many of the 60 saved parcels for the day are used. On 26 December the TMS answered 500 to every new test parcel for about five hours, so this backup was in real use.
- "No spare one is free" means that no saved parcel fits this failure reason, or that all 60 are used. Try another reason, or wait until the next day. One visitor can start 20 demo chats an hour, and all visitors together 150 a day.

## The TMS key is rejected

- **You see:** the red bar "The TMS refuses our key". The sync and the demo stop. The test hooks still work, because they use the caller's key.
- **What happens to the writes:** nothing is lost. Customers get "noted, not confirmed yet". Every waiting booking and STOP is tried once at each full hour, with its own Idempotency-Key, however long it takes. The chat shows "Waiting for the TMS"; **TMS problems** lists only those that may have reached the TMS before the key was rejected. The timeline shows the first try only. Two kinds go to a person: a booking whose slot has closed by the time the key works again, and, after a restart of the app, a change that may have reached the TMS more than 15 minutes earlier.
- **If the same key works again:** do nothing. Waiting writes go out by themselves at the next full hour. If `TMS_API_KEY` was changed by mistake, put the old value back and restart.
- **If you get a different key:** changing `TMS_API_KEY` alone is **not enough**; the log then says `own_tenant_failed`, and the demo and the sync stay off. Do this:

1. In `.env` on your computer, set `NEW_TMS_API_KEY`. `DATABASE_URL` and `ENCRYPTION_KEY` must be those of the live app.
2. Run `npm run switch-key`. It checks the new key and shows what would change. It changes nothing.
3. **Stop the app** in Northflank, then run `npm run switch-key -- --yes`. If it fails, nothing was changed.
4. Set `TMS_API_KEY` in Northflank to the new key and **start the app**. After about 90 seconds the import begins (**Status**). Then try `/demo`.
5. Set `TMS_API_KEY` in your `.env` too, empty `NEW_TMS_API_KEY`, and run `npm run register-webhook`.

All opt-outs stay. Changes the TMS had not confirmed go to a person and are never sent with the new key. Customers from before the switch get no new first message; **Not contacted** lists them as "Contacted before".

## Sarvam is off, or its credit is used up

- **You see:** a red bar for "out of credit", "failing" or "budget used up". Customers notice nothing, because our own reader reads every message. It understands unusual wording less well.
- **Budget used up:** it starts again at midnight. **Failing:** the app tries again after a minute.
- **Out of credit:** set `LLM_MODEL=off` and restart. The app remembers "out of credit" until a restart, so it also needs one after new credit. Compare `LLM_PRICES_JSON` with Sarvam's prices on 1 January.

## The database is asleep or full

- **Asleep** is normal: the first request after a quiet time is slower. Nothing to do.
- **Down, full or out of monthly hours:** pages with data show an error, but `/health` still says `ok`. No new "yes" can reach the TMS, because the app saves it first. Look at storage and compute hours in the Neon dashboard. If it is full, delete the demo chats (see "Delete data").
- **Out of hours:** wait for the new month, or make a new Neon project, set `DATABASE_URL`, run `npm run seed` and restart. The new database **does not know who said STOP**. Set `SYNC_ENABLED=false` before the first start, and leave it off until the `opt_outs` have been copied.

## A write is unclear

1. Open **TMS problems**, tab "Needs checking".
2. Look at the shipment in the TMS: `GET /v1/shipments/{awb}` with our key.
3. Compare it with the change in the list.
4. Click **It is in the TMS** or **It is not in the TMS**, and write what you saw. This only records the answer. It sends nothing.
5. If it was not in the TMS, open the chat, take over, and book it with the form.

Until step 4 is done, no other change is sent for that parcel.

## Roll back a deploy

Northflank deploys every push to `main`, without waiting for the GitHub tests.

1. **Fast:** in Northflank, deploy the last good build again. We have not practised this yet.
2. **Then correct the code:** on `dev`, run `git revert COMMIT`, push, wait for green tests, and merge into `main`.
3. Check `/health` (a low `uptime_s` shows the new start), then one chat from `/demo`.

Do not undo a migration. Migrations only add things, so the older code still runs.

## Delete data

Run this on your computer. `DATABASE_URL` in `.env` must be the live database. **Deleting cannot be undone.**

```bash
npm run purge -- --kind eval          # shows what would be deleted, deletes nothing
npm run purge -- --kind eval --yes    # test-hook chats and the judges' TMS keys
npm run purge -- --kind demo --yes    # demo chats
```

**After 31 January 2027:** first set `EVAL_HOOKS_ENABLED=false` and `DEMO_PAGE_ENABLED=false` and restart, so that no new chats arrive. Then run all three commands. Chats from the normal sync, our own shipments and our customers' opt-outs stay. To remove those as well, delete the Northflank service first and then the Neon project.
