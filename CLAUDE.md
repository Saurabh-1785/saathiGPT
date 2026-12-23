# Dellivery NDR Rescue

Chat agent that contacts a customer after a failed cash-on-delivery attempt, fixes the problem in English, Hinglish, Hindi or Tamil, and writes the result to the TMS exactly once. Entry for a challenge. Submission: Sunday 27 December 2026, 18:00 IST (hard limit 23:59). The live link must then work unattended until 31 January 2027.

## Where the truth is

1. `docs/tms-findings.md`: what the real TMS does. It wins over everything else. If it is missing, the sandbox checks have not been done, so do not guess TMS behaviour.
2. `data/pack/client_brief.md` and `data/pack/kickoff_transcript.md`: what the client asked for.
3. `spec/`: the full build specification, one file per section. "Section 8.7" is in `spec/08-business-rules.md`.
4. `spec/problem-statement.md`: the original challenge text. If `spec/` disagrees with it on a requirement, a test hook format or a submission rule, stop and tell me.

Read the spec files for the task before writing code. Do not load all of `spec/` at once; it is about 250 KB.

| Working on | Read |
| --- | --- |
| Anything, first time | `spec/00-locked-decisions.md`, `spec/02-architecture.md`, `spec/13-repository-structure.md` |
| `migrations/`, `src/db/` | `spec/04-database.md` |
| `src/tms/`, `src/write/` | `spec/05-state-machines.md`, sections 2.3, 3.3 and 9.9, and section 12.1 |
| `src/read/`, `src/llm/` | `spec/07-llm-contract.md`, sections 8.1 to 8.7, `spec/11-safety-design.md` |
| `src/rules/` | `spec/08-business-rules.md` |
| `src/chat/`, `src/scheduler.ts` | `spec/03-*.md`, `spec/05-state-machines.md`, `spec/06-conversation-design.md` |
| `src/routes/` | `spec/09-api-list.md` |
| `web/` | `spec/10-ops-console.md`, section 9.7 |
| Tests and eval | `spec/15-test-plan.md` |
| Docker, start order, deploy | `spec/16-deployment-steps.md`, `spec/14-environment-variables.md` |
| What to do next | `spec/17-build-plan.md` |

If the spec is wrong, unclear or contradicts itself, say so and ask. Do not quietly choose something else. When a decision changes, add two lines to `docs/architecture.md`.

`spec/reference/` holds two files:
- `stop-rules.mjs` is final. Port it to `src/read/stop.ts` without changing its behaviour.
- `local-reader-prototype.mjs` passes the pack and the 60 cases, but it is a prototype. Use its word lists and patterns, and write clean code. Ignore its `stop` function.

## Pilot dataset

The pack is in `data/pack/`. Git ignores it, so open files by their full path.

- `sample_conversations.jsonl`: 300 customer chats with the correct outcome (`gold`). Used by `npm run eval`.
- `ndr_events.jsonl`: 2,000 NDR events with names, phones and addresses. Do not open it directly. Scripts may read it, but must not print personal details. The app gets its NDRs from the TMS, not from this file.
- `client_brief.md`, `kickoff_transcript.md`, `README.md`: what the client wants.

## Rules that must never break

1. **No double booking.** One "yes" makes one row in `tms_writes`. Every retry of that row uses the SAME Idempotency-Key. Never create a new key to fix a late or lost write. If retries run out, read back with `GET /v1/shipments/{awb}`; if that is still unclear, mark it `needs_human`.
2. **STOP is final.** Send the one STOP confirmation, then never message that customer again. Check opt-out inside `src/chat/send.ts`, the only place that saves an outgoing message.
3. **No personal data to the LLM or the logs.** No phone, address, name or pincode. The address detector runs on every customer message before any LLM call. If it finds an address, the LLM never sees that message.
4. **The LLM only labels.** Every text a customer sees comes from `src/chat/templates.ts`.
5. **No promises** of refund, discount or free delivery, in any language.
6. **A TMS write needs an explicit "yes"** from the customer, or an ops user's action. STOP is the one exception. Abuse, off-topic, discount requests and silence never write.
7. **At most 28 TMS calls in any 61 seconds per API key.** Sliding window, not token bucket.
8. **Dates are in `Asia/Kolkata`.** Valid days are today to day +3, never a Sunday. Use `src/clock.ts`, never `new Date()` directly.
9. **Nothing polls the database,** and `/health` never touches it. This keeps the free Neon plan alive.
10. **No paid services, and no new outside services.** The only LLM is Sarvam, capped at 10 rupees a day. The app must work fully with `LLM_MODEL=off`.

## Code

- Node 24, TypeScript strict with `erasableSyntaxOnly`, ES modules, Fastify, plain SQL with postgres.js. No ORM, no Redis, no queue library, no date library.
- Exact versions are in section 2.4. Ask before adding any package that is not listed there.
- Only `src/write/service.ts` calls TMS write endpoints. Only `src/chat/engine.ts` changes conversation state. All SQL is in `src/db/queries.ts`, except `metrics.sql`.
- Migrations only add. Never rename or drop a column. Never edit a migration that has run on Neon.
- Small functions, plain names, few comments. The owner must be able to explain every file in a live walkthrough.

## Commands

These come from section 13.1. Create them on day 1.

- `npm run dev`: server and browser app, using `.env`
- `npm run build`: type check, Vite, then the esbuild bundle
- `npm test`: all tests, no network, `LLM_MODEL=fake`
- `npm run eval`: the 60 cases in `eval/cases.jsonl`, plus the 300 samples when `PACK_DIR` is set
- `npm run probe`: sandbox checks

## How to work

- One task at a time, from the current day in `spec/17-build-plan.md`. Do not start the next one alone.
- Write the test from section 15 first, see it fail, then write the code.
- Check the fake TMS state in tests, not only the reply text.
- Before saying a task is done, run `npm run build` and `npm test`, and show the result. After any change to rules, prompt or model, also run `npm run eval`.
- Never weaken, skip or delete a test, and never change an expected result in `eval/cases.jsonl`, to make something pass. Report the failure.
- Finish each task with: what changed, how it was tested, what is still open, in simple English and at most 8 lines.
- Work on branch `dev`. Commit after each finished task. Ask before every push. A push to `main` deploys the live app.

## Secrets and data

- Never read, print or edit `.env`. Ask the owner to change it. Names and fake values go in `.env.example`.
- Never commit `.env`, `data/` or `spec/`. The repository is public.
- Never run a script against the production database or the main TMS tenant without asking first. Sandbox checks use the `probe` tenant.
