// The conversation engine (sections 3.1, 3.2, 5.1, 5.2, 6 and 8.1). Only this file changes
// conversation state. Every text it sends comes from templates.ts, through send.ts.
import { randomBytes } from 'node:crypto';
import { istDate, now } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { noteSeq, noteWriter } from '../live.ts';
import { historyLines, lastQuestion, proposalSummary, type PromptFacts } from '../llm/prompt.v1.ts';
import { addressDoubts } from '../read/clauses.ts';
import { maskText } from '../read/mask.ts';
import { mayHoldPhone } from '../read/phone-number.ts';
import { readMessage, type LlmReader, type ReadResult } from '../read/reader.ts';
import { THANKS } from '../read/words.ts';
import type { SlotCloses, Slot } from '../rules/dates.ts';
import type { OpsUser } from '../session.ts';
import type { TmsClient, TmsTenant } from '../tms/client.ts';
import { DATE_PASSED, type RunResult, type WriteService } from '../write/service.ts';
import { openingLanguages, replyLanguage } from './language.ts';
import { openingText } from './opening.ts';
import { actionText, assertPincode, checkedAction, type OpsAction } from './ops-action.ts';
import { actionLine, bookingBody, fillWithDefaults, mergeRead, newDateOffer, nextStep, type Step, type StepContext } from './proposals.ts';
import { heldChat, inProgress, optedOut, Refusal, superseded } from './refusal.ts';
import { sendBot, type Outgoing } from './send.ts';
import { assertMove, type State } from './states.ts';
import { DONE_WORD, formatDay, type Lang, LANGS, render, slotName, type TemplateKey } from './templates.ts';

export type EngineDeps = {
  db: Db;
  tms: TmsClient;
  tenantFor: (tenantId: string) => Promise<TmsTenant>;
  writes: WriteService;
  llm: LlmReader | null;
  closes: SlotCloses;
  // Tells the scheduler the chat's next timer; null when it has none.
  onTimerSet?: (conversationId: string, at: Date | null) => void;
};

// The deadline of the request: 55 s for the test hooks, 25 s for the web chat (section 14.3).
export type TurnOptions = { deadlineAt: number; clientMsgId?: string };

type Turn = {
  c: q.ChatContext;
  // The STOP path saved the state and its one message itself.
  finished?: boolean;
  lang: Lang;
  out: Outgoing[];
  opts: TurnOptions;
  messageId: string;
  step: StepContext;
};

const OPEN = new Set(['queued', 'sending', 'unknown']);
const NO_TIMER = { nextAction: null, nextActionAt: null } as const;
const REQUEST = new Set(['reschedule', 'pay_online', 'refuse', 'fix_address', 'wants_delivery']);
const DELIVERY = new Set(['reschedule', 'pay_online', 'fix_address', 'wants_delivery']);
// Next to "are you a bot?" these ask for nothing more: the bot answers and repeats its open question.
const NOTHING_MORE = new Set(['ask_bot', 'unclear', 'greeting', 'off_topic', 'confirm_yes', 'confirm_no']);
const MESSAGES_WORD = /\b(?:messages?|msgs?|sms|texts?)\b|मैसेज|संदेश|செய்தி|மெசேஜ்/iu;
const PARCEL_WORD = /\b(?:parcel|order|delivery|package)\b|पार्सल|ऑर्डर|பார்சல்|ஆர்டர்/iu;
const OUTCOME: Record<string, string> = { reattempt: 'reattempt', address: 'address_updated', prepaid: 'prepaid', rto: 'rto' };

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
const sentences = (text: string) => text.split(/(?<=[.।?])\s+/u);
const withoutFirstSentence = (text: string) => sentences(text).slice(1).join(' ');
// "Sure." and "Theek hai." in every language: the first sentence of the question for a day and slot.
const SURE = LANGS.map((lang) => sentences(render('ask.day_slot', lang))[0]!);

export function createEngine(deps: EngineDeps) {
  const { db, writes } = deps;
  const queues = new Map<string, Promise<unknown>>();
  const timerSet = (id: string, at: Date | null) => deps.onTimerSet?.(id, at);

  // Messages of one chat are handled one after the other (section 3.2, step 2).
  function queued<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const run = (queues.get(id) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => {});
    queues.set(id, tail);
    void tail.then(() => queues.get(id) === tail && queues.delete(id));
    return run;
  }

  // ---------- helpers ----------

  function move(t: Turn, to: State, reason?: string): void {
    if (t.c.state === to && to !== 'confirming' && to !== 'collecting') return;
    assertMove(t.c.state as State, to, reason);
    t.c.state = to;
  }

  function say(t: Turn, key: string, text: string, hasAddress = false): void {
    t.out.push({ key, text, hasAddress });
  }

  function stepContext(c: q.ChatContext, lang: Lang, deadlineAt: number): StepContext {
    return {
      lang, tone: c.tone, at: now(), closes: deps.closes, city: c.city, cod: c.cod_amount, allowed: c.allowed_actions,
      served: async (pincode) => {
        if (await q.isPincodeServed(db, pincode)) return true;
        try {
          const answer = await deps.tms.checkPincode(await deps.tenantFor(c.tenant_id), pincode, { priority: 2, deadlineAt });
          if (answer.serviceable) await q.savePincodeServed(db, pincode);
          return answer.serviceable;
        } catch {
          return 'unknown';
        }
      },
    };
  }

  // It always follows a sentence of ours or stands alone, so a "Sure." in front of it is left out.
  function openQuestion(t: Turn): string {
    const { question } = t.c.draft;
    if (question) return SURE.some((sure) => question.startsWith(`${sure} `)) ? withoutFirstSentence(question) : question;
    if (t.c.reason_code === 'ADDRESS_ISSUE' && !t.c.draft.line1) return render('ask.address', t.lang);
    return withoutFirstSentence(render('ask.day_slot', t.lang));
  }

  // From the first reply on, an opening or a reminder is "collecting" (section 5.2, row 6).
  function toCollecting(t: Turn): void {
    if (['opening_sent', 'reminded', 'closed', 'resolved', 'offering_slot', 'needs_human'].includes(t.c.state)) move(t, 'collecting');
  }

  function handoff(t: Turn, reason: string, withMessage = true): void {
    move(t, 'needs_human');
    t.c.handoff_reason = reason;
    t.c.pending_field = null;
    t.c.draft.handoff_notice = withMessage;
    if (withMessage) say(t, 'handoff.customer', render('handoff.customer', t.lang));
  }

  // Sends a question or a proposal. `prefix` goes in front, in the same message.
  async function apply(t: Turn, step: Step, prefix = '', wrap?: (text: string) => string): Promise<void> {
    if (step.kind === 'handoff') return handoff(t, step.reason);
    const text = `${prefix}${wrap ? wrap(step.text) : step.text}`;
    await q.closeOpenProposal(db, t.c.id, 'replaced');
    if (step.kind === 'ask') {
      toCollecting(t);
      if (t.c.state === 'confirming') move(t, 'collecting');
      t.c.pending_field = step.pending;
    } else {
      if (t.c.state === 'writing') move(t, 'collecting'); // row 21, then row 9
      if (!['collecting', 'confirming'].includes(t.c.state)) toCollecting(t);
      await q.insertProposal(db, { conversationId: t.c.id, actions: step.actions, confirmText: step.text, origin: 'agent' });
      move(t, 'confirming');
      t.c.pending_field = null;
    }
    t.c.draft.question = step.text;
    say(t, `${prefix ? 'reply.money_short+' : ''}${step.key}`, text, step.hasAddress);
  }

  function dayAndSlot(t: Turn, date: string, slot: Slot) {
    return { day: formatDay(date, istDate(now()), t.lang), slot: slotName(slot, t.lang) };
  }

  function doneText(t: Turn, actions: q.Action[]): { key: string; text: string } {
    if (actions.length === 1) {
      const [a] = actions;
      if (a!.kind === 'reattempt') return { key: 'done.reattempt', text: render('done.reattempt', t.lang, dayAndSlot(t, String(a!.body.date), a!.body.slot as Slot)) };
      const key = `done.${a!.kind}` as TemplateKey;
      return { key, text: render(key, t.lang) };
    }
    const lines = actions.map((a) => actionLine(a, t.step)).join('\n');
    const offer = actions.some((a) => a.kind === 'reattempt') ? '' : `\n${sentences(render('done.address', t.lang)).at(-1)}`;
    return { key: 'done.multi', text: `${DONE_WORD[t.lang]}\n${lines}${offer}` };
  }

  function setOutcome(t: Turn, kinds: string[]): void {
    if (kinds.length === 0) return;
    const pick = kinds.at(-1) === 'rto' ? 'rto' : kinds.includes('reattempt') ? 'reattempt' : kinds.at(-1)!;
    t.c.outcome = OUTCOME[pick] ?? t.c.outcome;
    t.c.resolved_at ??= now();
  }

  // Row 27: repeat the booked result, no write.
  function repeatResult(t: Turn): void {
    const o = t.c.outcome;
    if (o === 'reattempt' && t.c.booked_date && t.c.booked_slot) {
      say(t, 'done.reattempt', render('done.reattempt', t.lang, dayAndSlot(t, t.c.booked_date, t.c.booked_slot as Slot)));
    } else if (o === 'address_updated') say(t, 'done.address', render('done.address', t.lang));
    else if (o === 'prepaid') say(t, 'done.prepaid', render('done.prepaid', t.lang));
    else if (o === 'rto') say(t, 'done.rto', render('done.rto', t.lang));
    else say(t, 'reply.thanks', render('reply.thanks', t.lang));
  }

  // ---------- writes ----------

  async function afterWrites(t: Turn, actions: q.Action[], results: RunResult[]): Promise<void> {
    if (results.some((r) => r.optedOut)) {
      move(t, 'opted_out');
      t.c.pending_field = null;
      return;
    }
    if (results.some((r) => r.status === 'needs_human')) return handoff(t, 'write_failed');
    if (results.some((r) => ['unknown', 'queued', 'sending'].includes(r.status))) {
      move(t, 'write_pending');
      say(t, 'write.noted', render('write.noted', t.lang));
      return;
    }

    const done = actions.filter((a) => results.some((r) => r.kind === a.kind && r.status === 'confirmed'));
    const failed = results.find((r) => r.status === 'rejected');
    setOutcome(t, done.map((a) => a.kind));
    if (!failed) {
      const { key, text } = doneText(t, done);
      move(t, done.some((a) => a.kind === 'reattempt' || a.kind === 'rto') ? 'resolved' : 'offering_slot');
      t.c.draft = { question: withoutFirstSentence(render('ask.day_slot', t.lang)) };
      t.c.pending_field = null;
      say(t, key, text, done.some((a) => a.kind === 'address'));
      return;
    }

    // From write_pending a person takes over any refusal (section 5.2, row 22).
    if (t.c.state === 'write_pending') return handoff(t, 'write_failed');

    // Section 6.6: list what worked, then ask about the failed part.
    const donePrefix = done.length ? `${DONE_WORD[t.lang]}\n${done.map((a) => actionLine(a, t.step)).join('\n')}\n` : '';
    const action = actions.find((a) => a.kind === failed.kind)!;
    if (failed.kind === 'reattempt' && ['BAD_DATE', 'BAD_SLOT', DATE_PASSED].includes(failed.code ?? '')) {
      // Midnight may have passed since the message came.
      t.step = { ...t.step, at: now() };
      const offer = newDateOffer({ date: String(action.body.date), slot: action.body.slot as Slot }, t.step, failed.code === DATE_PASSED);
      const confirm: Step = {
        kind: 'confirm', key: offer.key, text: render(offer.key, t.lang, dayAndSlot(t, offer.date, offer.slot)),
        actions: [{ kind: 'reattempt', body: bookingBody(offer.date, offer.slot) }],
      };
      t.c.draft = { goals: ['reattempt'], date: offer.date, slot: offer.slot };
      return apply(t, confirm, donePrefix);
    }
    if (failed.kind === 'address' && (failed.code === 'BAD_PINCODE' || failed.code === 'NOT_SERVICEABLE')) {
      const pincode = String(action.body.pincode);
      const key = failed.code === 'BAD_PINCODE' ? 'pin.wrong_length' : 'pin.not_served';
      t.c.draft = { ...t.c.draft, goals: ['address'], rejected_pincodes: [...(t.c.draft.rejected_pincodes ?? []), pincode] };
      delete t.c.draft.pincode;
      return apply(t, { kind: 'ask', key, text: render(key, t.lang, { pincode, city: t.c.city }), pending: 'pincode' }, donePrefix);
    }
    return handoff(t, 'write_failed');
  }

  async function acceptAndWrite(t: Turn): Promise<void> {
    const proposal = await q.openProposal(db, t.c.id);
    if (!proposal) return repeatResult(t);
    const accepted = await writes.acceptYes({ conversationId: t.c.id, proposalId: proposal.id, messageId: t.messageId });
    if (accepted.verdict === 'human') return handoff(t, accepted.reason === 'needs_human' ? 'write_failed' : 'change_after_booking');
    if (accepted.verdict === 'opted_out' || accepted.verdict === 'human_mode') {
      // The phone said STOP on another chat, or a person took over first: nothing is sent or saved here.
      t.finished = true;
      t.out = [];
      return;
    }
    if (accepted.verdict === 'already_answered' || accepted.writes.length === 0) {
      move(t, t.c.outcome ? 'resolved' : 'collecting');
      return repeatResult(t);
    }
    move(t, 'writing');
    const results = await writes.runWrites(accepted.writes.map((w) => w.id), { deadlineAt: t.opts.deadlineAt, priority: 1 });
    t.c.unclear_count = 0;
    await afterWrites(t, proposal.actions.filter((a) => accepted.writes.some((w) => w.kind === a.kind)), results);
  }

  // ---------- STOP (section 3.6) ----------

  async function optOut(t: Turn, rule: string): Promise<string[]> {
    let writeIds: string[] = [];
    const sent = await db.begin(async (tx) => {
      writeIds = await q.saveOptOut(tx, { tenantId: t.c.tenant_id, shipmentId: t.c.shipment_id, conversationId: t.c.id, phoneHash: t.c.phone_hash });
      await q.insertEvent(tx, { tenantId: t.c.tenant_id, shipmentId: t.c.shipment_id, conversationId: t.c.id, type: 'customer_opted_out', actor: 'customer', data: { rule } });
      return sendBot(tx, t.c.id, [{ key: 'stop.done', text: render('stop.done', t.lang) }], { stopConfirmation: true });
    });
    t.c.state = 'opted_out';
    t.finished = true;
    timerSet(t.c.id, null);
    await writes.sendOptOuts(writeIds, { deadlineAt: t.opts.deadlineAt, priority: 1 });
    return sent;
  }

  // ---------- "are you a bot?" (section 11.6) ----------

  function asksMore(t: Turn, r: ReadResult, rest: string): boolean {
    if (t.c.draft.stop_asked === 'cancel') return MESSAGES_WORD.test(rest) || PARCEL_WORD.test(rest) || r.intents.includes('refuse');
    return r.address !== undefined || r.intents.some((x) => !NOTHING_MORE.has(x));
  }

  // Changes nothing: an open confirmation, a booking and the unclear count stay as they are.
  function answerBotQuestion(t: Turn): void {
    if (t.c.state === 'closed') return;
    if (['opening_sent', 'reminded', 'needs_human'].includes(t.c.state)) {
      move(t, 'collecting');
      t.c.handoff_reason = null;
    }
    const asked = t.c.draft.stop_asked;
    const open =
      ['resolved', 'write_pending'].includes(t.c.state) ? ''
        : asked === 'cancel' ? render('ask.stop_or_cancel', t.lang)
        : asked === 'deliver' ? render('ask.stop_or_deliver', t.lang, { open_question: openQuestion(t) })
        : openQuestion(t);
    say(t, 'reply.are_you_a_bot', render('reply.are_you_a_bot', t.lang, { open_question: open }).trim());
  }

  // The message also asked for something: the answer goes in front of what the bot says to that, which
  // brings the one question. Before a hand-off the HELP hint is left out, because the team has it already.
  function answerBotFirst(t: Turn): void {
    const first = t.out[0];
    if (!first || first.key === 'reply.are_you_a_bot') return;
    const answer = render('reply.are_you_a_bot', t.lang, { open_question: '' }).trim();
    first.text = `${first.key === 'handoff.customer' ? sentences(answer)[0] : answer} ${first.text}`;
    first.key = `reply.are_you_a_bot+${first.key}`;
  }

  // ---------- one customer message ----------

  // Section 8.8: a change after a booking starts from what the TMS holds now; only the part the
  // customer names changes. Not after an RTO.
  function fromBooking(t: Turn): q.Draft {
    const c = t.c;
    if (!['resolved', 'offering_slot'].includes(c.state) || !c.outcome || c.outcome === 'rto') return c.draft;
    const d: q.Draft = { ...c.draft };
    if (c.booked_date && c.booked_slot) {
      d.date ??= c.booked_date;
      d.slot ??= c.booked_slot as Slot;
    }
    d.line1 ??= c.ship_line1;
    d.landmark ??= c.ship_landmark ?? '';
    d.pincode ??= c.ship_pincode;
    // The TMS holds this address already, so its names are not asked about again.
    d.checked_words = [...(d.checked_words ?? []), ...addressDoubts(c.ship_line1), ...addressDoubts(c.ship_landmark ?? '')];
    return d;
  }

  // Section 8.1: a new request while a confirmation is open replaces the proposal. A refusal drops
  // the delivery goals and a delivery request drops the return; two wishes count as a contradiction
  // only when both stand in the same message.
  function replaceOpenGoals(t: Turn, d: q.Draft, r: ReadResult): q.Draft {
    if (t.c.state !== 'confirming') return d;
    const refuses = r.intents.includes('refuse');
    const delivers = r.intents.some((x) => DELIVERY.has(x)) || r.address !== undefined;
    if (refuses === delivers) return d;
    const { contradiction: _c, rto_reason: _r, ...rest } = d;
    const goals = (d.goals ?? []).filter((g) => (refuses ? g === 'rto' : g !== 'rto'));
    return { ...rest, goals };
  }

  // Section 8.1: a yes whose day, slot and address are all those of the open proposal is a plain
  // yes, even with reschedule beside it. From Sarvam only with high confidence. Any other value is a change.
  function sameAsProposal(t: Turn, r: ReadResult): boolean {
    const i = r.intents;
    if (!i.includes('confirm_yes') || !i.every((x) => x === 'confirm_yes' || x === 'reschedule' || x === 'wants_delivery')) return false;
    if (r.source === 'llm' && r.confidence !== 'high') return false;
    const d = t.c.draft;
    const m = mergeRead(d, r, now(), deps.closes).draft;
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    return (['date', 'slot', 'line1', 'landmark', 'pincode', 'goals'] as const).every((k) => same(m[k], d[k]));
  }

  async function request(t: Turn, r: ReadResult, money: boolean): Promise<boolean> {
    const merged = mergeRead(replaceOpenGoals(t, fromBooking(t), r), r, now(), deps.closes);
    const step = await nextStep(merged.draft, t.step, merged.badPincode);
    if (!step) return false;
    t.c.draft = merged.draft;
    t.c.draft.plain_yes = 0;
    t.c.unclear_count = 0;
    await apply(t, step, money ? `${render('reply.money_short', t.lang)} ` : '');
    return true;
  }

  async function unclear(t: Turn, reply: () => void): Promise<void> {
    t.c.unclear_count += 1;
    if (t.c.unclear_count >= 3) return handoff(t, 'unclear');
    toCollecting(t);
    reply();
  }

  async function route(t: Turn, read: Awaited<ReturnType<typeof readMessage>>, text: string): Promise<void> {
    const r = read.result;
    const i = r.intents;
    const d = t.c.draft;
    const plainYes = i.length === 1 && i[0] === 'confirm_yes';
    const plainNo = i.length === 1 && i[0] === 'confirm_no';
    const hasRequest = i.some((x) => REQUEST.has(x)) || r.address !== undefined;
    const money = i.includes('ask_money');
    const thanks = THANKS.test(text.trim());

    // A STOP "ask" (section 8.7): stop the messages, or the parcel?
    if (read.stop === 'ask') {
      const delivery = r.day.type !== 'none' || r.slot !== 'none' || r.intents.some((x) => x === 'reschedule' || x === 'wants_delivery');
      if (delivery) {
        const merged = mergeRead(d, r, now(), deps.closes);
        const step = await nextStep(merged.draft, t.step);
        if (step && step.kind !== 'handoff') {
          t.c.draft = { ...merged.draft, stop_asked: 'deliver' };
          return apply(t, step, '', (q2) => render('ask.stop_or_deliver', t.lang, { open_question: q2 }));
        }
      }
      t.c.draft = { ...d, stop_asked: 'cancel' };
      await q.closeOpenProposal(db, t.c.id, 'replaced');
      toCollecting(t);
      if (t.c.state === 'confirming') move(t, 'collecting');
      t.c.pending_field = 'stop_or_cancel';
      say(t, 'ask.stop_or_cancel', render('ask.stop_or_cancel', t.lang));
      return;
    }

    // A chat that waits for the team stays quiet, as for any other message (section 5.2, row 31).
    if (i.includes('ask_bot') && !asksMore(t, r, text) && (t.c.state !== 'needs_human' || t.c.handoff_reason === 'no_reply')) return answerBotQuestion(t);

    if (d.stop_asked === 'cancel') {
      delete t.c.draft.stop_asked;
      t.c.pending_field = null;
      if (MESSAGES_WORD.test(text)) {
        t.out.push(...(await optOut(t, 'stop_or_cancel: messages')).map((x) => ({ key: 'stop.done', text: x })));
        return;
      }
      if (PARCEL_WORD.test(text) || i.includes('refuse')) {
        t.c.draft = { goals: ['rto'], rto_reason: 'does_not_want' };
        const step = await nextStep(t.c.draft, t.step);
        return apply(t, step!);
      }
      return handoff(t, 'unclear', false);
    }
    if (d.stop_asked === 'deliver') {
      delete t.c.draft.stop_asked;
      if (!plainYes && !plainNo && !hasRequest) return handoff(t, 'unclear', false);
    }

    // Section 5.2, rows 30 and 31.
    if (t.c.state === 'needs_human') {
      if (t.c.handoff_reason !== 'no_reply') {
        if (!d.handoff_notice) {
          t.c.draft.handoff_notice = true;
          say(t, 'handoff.customer', render('handoff.customer', t.lang));
        }
        return;
      }
      t.c.handoff_reason = null;
    }

    if (i.includes('want_human')) return handoff(t, 'customer_asked');
    if (i.includes('already_received')) return handoff(t, 'already_received');

    // Rows 36 and 37: a closed chat opens again only for a real request.
    if (t.c.state === 'closed' && !hasRequest) return;
    if (t.c.state === 'write_pending') {
      if (hasRequest) {
        // Section 5.6: nothing new is sent, and the person who gets the chat sees the new wish.
        t.c.draft = mergeRead({ ...d, goals: [] }, r, now(), deps.closes).draft;
        return handoff(t, 'change_after_booking');
      }
      say(t, 'write.noted', render('write.noted', t.lang));
      return;
    }

    if (t.c.state === 'confirming') {
      if (plainYes || sameAsProposal(t, r)) return acceptAndWrite(t);
      if (plainNo) {
        const proposalId = await q.closeOpenProposal(db, t.c.id, 'declined');
        await chatEvent(db, t.c, 'customer_declined', 'customer', { proposal_id: proposalId });
        if (d.dayNote === 'too_far') return handoff(t, 'other');
        move(t, 'collecting');
        t.c.pending_field = 'intent';
        // The declined goal is dropped; the details already given stay.
        const { goals: _goals, contradiction: _c, ...kept } = d;
        t.c.draft = { ...kept, question: render('ask.after_no', t.lang) };
        say(t, 'ask.after_no', render('ask.after_no', t.lang));
        return;
      }
    }
    if (t.c.state === 'resolved' && (plainYes || thanks)) return repeatResult(t);
    if (t.c.state === 'offering_slot') {
      if (plainNo || thanks) {
        move(t, 'resolved');
        say(t, 'reply.thanks', render('reply.thanks', t.lang));
        return;
      }
      if (plainYes) {
        t.c.draft = { ...d, question: render('ask.day_slot', t.lang) };
        say(t, 'ask.day_slot', render('ask.day_slot', t.lang));
        return;
      }
    }

    // Abuse with no real request (row 35). A resolved or needs_human chat gets no reply.
    if (i.includes('abuse') && !hasRequest) {
      if (['resolved', 'needs_human'].includes(t.c.state)) return;
      move(t, 'closed');
      t.c.close_reason = 'abuse';
      t.c.pending_field = null;
      say(t, 'reply.abuse', render('reply.abuse', t.lang));
      return;
    }

    if (hasRequest && (await request(t, r, money))) return;

    if (money) {
      toCollecting(t);
      t.c.draft = { ...d, question: render('ask.day_slot', t.lang) };
      say(t, 'reply.money', render('reply.money', t.lang));
      return;
    }

    if (plainYes) return plainYesOutsideConfirming(t);
    if (plainNo && t.c.reason_code === 'CUSTOMER_REFUSED' && ['opening_sent', 'reminded', 'collecting'].includes(t.c.state)) {
      t.c.draft = { goals: ['rto'], rto_reason: 'does_not_want' };
      return apply(t, (await nextStep(t.c.draft, t.step))!);
    }

    if (i.includes('greeting')) {
      toCollecting(t);
      say(t, 'open_question', openQuestion(t));
      return;
    }
    if (i.includes('ask_order')) {
      toCollecting(t);
      const vars = { brand: t.c.brand_name, item: t.c.item_name ?? t.c.brand_name, cod: String(t.c.cod_amount ?? ''), open_question: openQuestion(t) };
      say(t, 'reply.order_info', render('reply.order_info', t.lang, vars));
      return;
    }
    if (i.includes('courier_never_came')) {
      toCollecting(t);
      say(t, 'reply.courier_never_came', render('reply.courier_never_came', t.lang, { open_question: openQuestion(t) }));
      return;
    }
    if (i.includes('off_topic')) {
      return unclear(t, () => {
        const first = sentences(render('reply.off_topic', t.lang, { brand: t.c.brand_name }))[0];
        say(t, 'reply.off_topic', `${first} ${openQuestion(t)}`);
      });
    }
    return unclear(t, () => say(t, 'reply.unclear', render('reply.unclear', t.lang, { open_question: openQuestion(t) })));
  }

  // Section 8.1: what a plain "yes" means outside a confirmation.
  async function plainYesOutsideConfirming(t: Turn): Promise<void> {
    if (t.c.state === 'opening_sent' || t.c.state === 'reminded' || t.c.state === 'closed') {
      if (t.c.reason_code === 'COD_NOT_READY' && t.c.allowed_actions.includes('prepaid')) {
        t.c.draft = { goals: ['prepaid'] };
        return apply(t, (await nextStep(t.c.draft, t.step))!);
      }
      const key = t.c.reason_code === 'ADDRESS_ISSUE' ? 'ask.address' : 'ask.day_slot';
      toCollecting(t);
      t.c.pending_field = key === 'ask.address' ? 'address' : 'day_slot';
      t.c.draft = { ...t.c.draft, question: render(key, t.lang) };
      say(t, key, render(key, t.lang));
      return;
    }
    const d = t.c.draft;
    d.plain_yes = (d.plain_yes ?? 0) + 1;
    if (d.plain_yes >= 2 && fillWithDefaults(d, t.step)) {
      const step = await nextStep(d, t.step);
      if (step) return apply(t, step);
    }
    toCollecting(t);
    say(t, 'open_question', openQuestion(t));
  }

  // ---------- timers (section 3.4; the scheduler runs them) ----------

  function timer(c: q.ChatContext): { nextAction: 'remind' | 'handoff' | 'settle' | null; nextActionAt: Date | null } {
    const at = (min: number) => new Date(now().getTime() + min * 60_000);
    if (c.state === 'collecting' || c.state === 'confirming' || c.state === 'opening_sent') {
      return c.reminder_count === 0
        ? { nextAction: 'remind', nextActionAt: at(c.remind_after_min) }
        : { nextAction: 'handoff', nextActionAt: at(c.handoff_after_min) };
    }
    if (c.state === 'offering_slot') return { nextAction: 'settle', nextActionAt: at(60) };
    return { nextAction: null, nextActionAt: null };
  }

  // What the LLM prompt may know about the chat (section 7.2): no name, city, AWB or pincode.
  async function llmFacts(c: q.ChatContext): Promise<PromptFacts> {
    const proposal = c.state === 'confirming' ? await q.openProposal(db, c.id) : undefined;
    // The text as written stays here; only the answer goes on.
    const earlier = (await q.recentMessages(db, c.id, 4)).map(({ body, ...m }) => ({ ...m, has_phone: mayHoldPhone(body) }));
    return {
      reasonCode: c.reason_code,
      itemName: c.item_name,
      brand: c.brand_name,
      lastQuestion: lastQuestion(c),
      proposalSummary: proposalSummary(proposal?.actions, istDate(now())),
      history: historyLines(earlier),
    };
  }

  async function handleCustomerMessage(conversationId: string, text: string, opts: TurnOptions): Promise<{ messages: string[] }> {
    return queued(conversationId, async () => {
      const c = await q.chatContext(db, conversationId);
      if (!c) throw new Error('no such conversation');
      const read = await readMessage(
        text,
        {
          customerNames: [c.customer_name], pendingField: c.pending_field, addressChat: c.reason_code === 'ADDRESS_ISSUE',
          deadlineAt: opts.deadlineAt, llmFacts: () => llmFacts(c),
        },
        // While a person has the chat, only the STOP rules read the message.
        c.mode === 'human' ? null : deps.llm,
      );
      const msg = await q.insertMessage(db, {
        conversationId, sender: 'customer', body: text, bodyMasked: String(read.masked), hasAddress: read.hasAddress, clientMsgId: opts.clientMsgId ?? null,
      });
      noteSeq(conversationId, msg.seq);
      if (read.llmCall) await q.insertLlmCall(db, { ...read.llmCall, conversationId, messageId: msg.id });
      const ev = (type: string, data: Record<string, unknown>) =>
        q.insertEvent(db, { tenantId: c.tenant_id, shipmentId: c.shipment_id, conversationId, type, actor: 'customer', data });
      await ev('message_received', { seq: msg.seq, has_address: read.hasAddress });
      if (c.mode === 'agent') {
        await q.insertEvent(db, {
          tenantId: c.tenant_id, shipmentId: c.shipment_id, conversationId, type: 'message_read', actor: 'agent',
          data: {
            intents: read.result.intents, reader: read.route, confidence: read.result.confidence,
            // The LLM saw an address the detector had missed (section 7.3). Counted on the Status page.
            ...(read.possibleAddressLeak ? { possible_address_leak: true } : {}),
          },
        });
      }
      await q.noteCustomerMessage(db, conversationId);

      if (c.state === 'opted_out') {
        await q.insertEvent(db, { tenantId: c.tenant_id, shipmentId: c.shipment_id, conversationId, type: 'reply_dropped', actor: 'agent', data: { reason: 'opted_out' } });
        return { messages: [] };
      }

      const addressOnly = read.hasAddress && read.result.intents.every((x) => x === 'fix_address');
      const lang = replyLanguage(text, c.reply_language as Lang, c.languages, {
        llmLanguage: read.result.source === 'llm' ? read.result.language : undefined,
        addressOnly,
      });
      const t: Turn = { c: { ...c, draft: { ...c.draft }, reply_language: lang }, lang, out: [], opts, messageId: msg.id, step: stepContext(c, lang, opts.deadlineAt) };

      if (read.stop === 'opt_out') return { messages: await optOut(t, read.route === 'llm' ? 'llm opt_out' : 'stop rules') };
      // Human mode: only a clear STOP acts (section 3.2, step 4).
      if (c.mode === 'human') return { messages: [] };

      await route(t, read, read.rest);
      if (read.result.intents.includes('ask_bot') && !t.finished) answerBotFirst(t);
      if (t.finished) return { messages: t.out.map((o) => o.text) };
      return { messages: await finish(t) };
    });
  }

  // Saves the turn and its replies in one step, under the row lock a takeover needs too. If a person
  // took over while the bot was working, nothing of the turn stays, and sendBot drops the reply
  // (section 3.5, step 4); only a write the customer accepted before still moves the state (step 5).
  function finish(t: Turn): Promise<string[]> {
    return db.begin(async (tx) => {
      const row = await q.lockConversation(tx, t.c.id);
      if (row!.mode === 'human') {
        await q.closeOpenProposal(tx, t.c.id, 'replaced');
        await followWrites(tx, t.c.id);
      } else if (row!.state !== 'opted_out') {
        if (row!.state !== 'closed' && t.c.state === 'closed') await chatEvent(tx, t.c, 'conversation_closed', 'agent', { reason: t.c.close_reason });
        if (row!.state === 'closed' && t.c.state !== 'closed') await chatEvent(tx, t.c, 'conversation_reopened', 'customer');
        await save(tx, t.c, timer(t.c));
      }
      return sendBot(tx, t.c.id, t.out);
    });
  }

  async function save(tx: Db, c: q.ChatContext, next: ReturnType<typeof timer>): Promise<void> {
    // The TMS can say OPTED_OUT too (section 5.3). A confirmed outcome from before stays.
    const outcome = c.outcome ?? (c.state === 'opted_out' ? 'opted_out' : null);
    const handedOff = await q.saveConversation(tx, { ...c, outcome, ...next });
    if (handedOff) await chatEvent(tx, c, 'handed_to_ops', 'agent', { reason: c.handoff_reason });
    timerSet(c.id, next.nextActionAt);
  }

  function chatEvent(on: Db, c: q.ChatContext, type: string, actor: 'agent' | 'customer', data: Record<string, unknown> = {}): Promise<void> {
    return q.insertEvent(on, { tenantId: c.tenant_id, shipmentId: c.shipment_id, conversationId: c.id, type, actor, data });
  }

  function turnFor(c: q.ChatContext): Turn {
    const lang = c.reply_language as Lang;
    const deadlineAt = now().getTime();
    return { c: { ...c, draft: { ...c.draft } }, lang, out: [], opts: { deadlineAt }, messageId: '', step: stepContext(c, lang, deadlineAt) };
  }

  // A timer is due (section 3.4, section 5.2 rows 4, 5, 12, 13 and 26). The row is locked and every
  // check is made again, so a second app copy firing for the same timer finds nothing to do.
  // `early`: the console's "Run timer now" runs the next one before its time. Answers what was done.
  async function onTimer(conversationId: string, early = false): Promise<q.ChatContext['next_action']> {
    return queued(conversationId, () =>
      db.begin(async (tx) => {
        await q.lockConversation(tx, conversationId);
        const c = await q.chatContext(tx, conversationId);
        if (!c?.next_action || !c.next_action_at) return null;
        const nothing = async () => {
          await save(tx, c, NO_TIMER);
          return null;
        };
        if (!early && c.next_action_at.getTime() > now().getTime()) {
          timerSet(c.id, c.next_action_at);
          return null;
        }
        if (c.mode !== 'agent' || c.state === 'opted_out') return nothing();
        const t = turnFor(c);
        const at = (min: number) => new Date(now().getTime() + min * 60_000);

        if (c.next_action === 'settle') {
          if (c.state === 'offering_slot') move(t, 'resolved');
          await save(tx, t.c, NO_TIMER);
          return 'settle';
        }
        // Never a hand-off without the one reminder; a reply since the last message clears the timer.
        if (!['opening_sent', 'reminded', 'collecting', 'confirming'].includes(c.state) || c.customer_wrote_last) {
          return nothing();
        }
        if (c.reminder_count === 0) {
          const text = render('reminder', t.lang, { name: firstName(c.customer_name), brand: c.brand_name, open_question: openQuestion(t) });
          const sent = await sendBot(tx, c.id, [{ key: 'reminder', text }]);
          if (!sent.length) return nothing();
          await q.markReminded(tx, c.id);
          if (c.state === 'opening_sent') move(t, 'reminded');
          await save(tx, t.c, { nextAction: 'handoff', nextActionAt: at(c.handoff_after_min) });
          return 'remind';
        }
        handoff(t, 'no_reply', false);
        await save(tx, t.c, NO_TIMER);
        return 'handoff';
      }),
    );
  }

  // The background writes of the last "yes" are all final (section 5.2, rows 18 to 23). The chat
  // hears the result only if it is still waiting for it; after STOP or a takeover nothing is sent.
  function onWritesSettled(conversationId: string): Promise<void> {
    return queued(conversationId, () => tellResult(conversationId));
  }

  async function tellResult(conversationId: string): Promise<void> {
    const c = await q.chatContext(db, conversationId);
    if (!c || !['writing', 'write_pending'].includes(c.state)) return;
    if (c.mode === 'human') {
      return db.begin(async (tx) => {
        await q.lockConversation(tx, conversationId);
        await followWrites(tx, conversationId);
      });
    }
    const proposal = await q.lastAcceptedProposal(db, conversationId);
    if (!proposal) return;
    const rows = await q.proposalWrites(db, proposal.id);
    if (!rows.length || rows.some((r) => OPEN.has(r.status))) return;
    const t = turnFor(c);
    const results: RunResult[] = rows.map((r) => ({
      id: r.id, kind: r.kind, status: r.status, optedOut: false, ...(r.last_error ? { code: r.last_error } : {}),
    }));
    await afterWrites(t, proposal.actions.filter((a) => rows.some((r) => r.kind === a.kind)), results);
    await finish(t);
  }

  // ---------- a person has the chat (section 3.5) ----------

  // The state follows the writes of the last "yes" or ops action, and nothing is said. Runs in the
  // caller's transaction, with the conversation row locked.
  async function followWrites(tx: Db, conversationId: string): Promise<void> {
    const c = await q.chatContext(tx, conversationId);
    if (!c || !['writing', 'write_pending'].includes(c.state)) return;
    const proposal = await q.lastAcceptedProposal(tx, conversationId);
    const rows = proposal ? await q.proposalWrites(tx, proposal.id) : [];
    if (!rows.length) return;
    const t = turnFor(c);
    setOutcome(t, rows.filter((r) => r.status === 'confirmed').map((r) => r.kind));
    if (await q.shipmentOptedOut(tx, c.shipment_id)) move(t, 'opted_out');
    else if (rows.some((r) => OPEN.has(r.status))) move(t, 'write_pending');
    else if (rows.every((r) => r.status === 'confirmed')) move(t, 'resolved');
    else {
      move(t, 'needs_human');
      t.c.handoff_reason = 'write_failed';
    }
    await save(tx, t.c, NO_TIMER);
  }

  const opsEvent = (c: q.LockedChat, user: OpsUser, type: string, data: Record<string, unknown>) =>
    ({ tenantId: c.tenant_id, shipmentId: c.shipment_id, conversationId: c.id, type, actor: 'human' as const, opsUserId: user.id, data });

  // Does not wait in the chat's queue: a bot turn that is running now finds the new mode in finish().
  // The first click wins. The same person may click again.
  async function takeOver(conversationId: string, user: OpsUser): Promise<void> {
    await db.begin(async (tx) => {
      const c = await q.lockedChat(tx, conversationId);
      if (!c) throw new Refusal('not_found', 'Not found.');
      if (c.opted_out) throw optedOut();
      if (c.close_reason === 'superseded') throw superseded();
      if (c.mode === 'human' && c.assigned_to === user.id) return;
      if (c.mode === 'human') throw new Refusal('already_taken', `${c.holder} has already taken this chat over.`);
      await q.setHolder(tx, c.id, user.id);
      await q.insertEvent(tx, opsEvent(c, user, 'human_took_over', { state: c.state }));
    });
    timerSet(conversationId, null);
    noteWriter(conversationId, 'team');
  }

  // Section 3.5, hand back: the state comes from facts. A write that is still open counts before an
  // earlier confirmed one. The bot sends nothing and sets no timer; it answers the next message.
  async function handBack(conversationId: string, user: OpsUser): Promise<{ state: State }> {
    const state = await db.begin(async (tx) => {
      const held = await q.lockedChat(tx, conversationId);
      if (!held) throw new Refusal('not_found', 'Not found.');
      if (held.mode !== 'human') throw new Refusal('wrong_state', 'The bot already has this chat.');
      if (held.assigned_to !== user.id && user.role !== 'admin') throw new Refusal('not_allowed', `${held.holder} has this chat.`);

      // A newer test-hook chat replaced this one: only free it, it stays closed (row 40).
      if (held.close_reason === 'superseded') {
        await q.setHolder(tx, conversationId, null);
        return 'closed' as State;
      }
      const writesDone = await q.conversationWrites(tx, conversationId);
      const confirmed = writesDone.filter((w) => w.status === 'confirmed').map((w) => w.kind);
      const to: State = held.opted_out ? 'opted_out' : writesDone.some((w) => OPEN.has(w.status)) ? 'write_pending' : confirmed.length ? 'resolved' : 'collecting';
      const t = turnFor((await q.chatContext(tx, conversationId))!);
      setOutcome(t, confirmed);
      if (held.state !== 'opted_out') assertMove(held.state as State, to, 'hand_back');
      await q.closeOpenProposal(tx, conversationId, 'replaced');
      await save(tx, { ...t.c, state: to, draft: {}, pending_field: null, handoff_reason: null, close_reason: null, unclear_count: 0 }, NO_TIMER);
      await q.setHolder(tx, conversationId, null);
      await q.insertEvent(tx, opsEvent(held, user, 'human_handed_back', { state: to }));
      return to;
    });
    noteWriter(conversationId, 'bot');
    return { state };
  }

  // The address form asks this when its pincode field loses focus. Throws a Refusal when it is wrong.
  async function pincodeCheck(conversationId: string, pincode: string, opts: { deadlineAt: number }): Promise<void> {
    const c = await q.chatContext(db, conversationId);
    if (!c) throw new Refusal('not_found', 'Not found.');
    await assertPincode(pincode, c.city, stepContext(c, 'en', opts.deadlineAt).served);
  }

  // Book, change the address, switch to prepaid or mark RTO. The checks and the row come first; the
  // sending then waits in the chat's queue, so a STOP that arrives meanwhile is handled after it.
  async function opsAction(conversationId: string, user: OpsUser, body: OpsAction, opts: { deadlineAt: number }): Promise<{ write_ids: string[]; status: string }> {
    await db.begin((tx) => heldChat(tx, conversationId, user));
    const c = (await q.chatContext(db, conversationId))!;
    const action = await checkedAction(body, c, stepContext(c, 'en', opts.deadlineAt));
    const accepted = await writes.acceptFromPerson({ conversationId, user, action, text: actionText(action), replace: body.replace === true });
    if (accepted.writes.length === 0) return { write_ids: accepted.repeat, status: 'confirmed' };
    const ids = accepted.writes.map((w) => w.id);
    return queued(conversationId, async () => {
      const results = await writes.runWrites(ids, { deadlineAt: opts.deadlineAt, priority: 1 });
      await tellResult(conversationId);
      return { write_ids: ids, status: results[0]!.status };
    });
  }

  // Row 34. The bot has the chat again, so a real request after this gets an answer (row 36).
  async function closeByOps(conversationId: string, user: OpsUser, note: string): Promise<void> {
    // Answered at once, without waiting in the queue behind that write.
    if (await q.hasOpenWrite(db, conversationId)) throw inProgress();
    await queued(conversationId, () =>
      db.begin(async (tx) => {
        const held = await q.lockedChat(tx, conversationId);
        if (!held) throw new Refusal('not_found', 'Not found.');
        if (held.opted_out) throw optedOut();
        if (held.mode === 'human' && held.assigned_to !== user.id && user.role !== 'admin') throw new Refusal('not_allowed', `${held.holder} has this chat.`);
        if (held.state === 'closed') throw new Refusal('wrong_state', 'This chat is already closed.');
        if (['writing', 'write_pending'].includes(held.state) || (await q.hasOpenWrite(tx, conversationId))) throw inProgress();
        const c = (await q.chatContext(tx, conversationId))!;
        assertMove(c.state as State, 'closed');
        await q.closeOpenProposal(tx, conversationId, 'replaced');
        await save(tx, { ...c, state: 'closed', close_reason: 'ops_closed', pending_field: null }, NO_TIMER);
        await q.setHolder(tx, conversationId, null);
        await q.insertEvent(tx, opsEvent(held, user, 'conversation_closed', { reason: 'ops_closed', note: maskText(note, [held.customer_name]) }));
      }),
    );
    noteWriter(conversationId, 'bot');
  }

  // Section 5.3, rows 12 and 13. The outcome is saved for the metrics; the chat stays in the ops
  // queue until a person tells the customer and hands it back.
  async function settleWrite(writeId: string, user: OpsUser, inTms: boolean, note: string): Promise<void> {
    const w = await writes.settleByHand({ writeId, user, inTms, note });
    if (!inTms || !w.conversation_id || w.kind === 'opt_out') return;
    const t = turnFor((await q.chatContext(db, w.conversation_id))!);
    setOutcome(t, (await q.conversationWrites(db, w.conversation_id)).filter((x) => x.status === 'confirmed').map((x) => x.kind));
    await q.saveOutcome(db, w.conversation_id, t.c.outcome, t.c.resolved_at);
  }

  // ---------- the first message ----------

  async function startConversation(o: {
    tenantId: string; shipmentId: string; ndrId: string; source: 'live' | 'eval' | 'demo'; ndrClosed?: boolean;
    // Only the demo page's backup gives one: the visitor's choice counts, not the parcel's. Null: by city.
    language?: 'en' | 'hi' | 'ta' | null;
  }): Promise<{ conversationId: string; messages: string[] }> {
    const s = await q.shipmentForStart(db, o.shipmentId, o.ndrId);
    if (!s) throw new Error('no such shipment');
    const chatToken = randomBytes(32).toString('base64url');
    const langs = openingLanguages(o.language === undefined ? s.preferred_language : o.language, s.city, s.languages) as Lang[];
    const base = { tenantId: o.tenantId, shipmentId: o.shipmentId, ndrId: o.ndrId, source: o.source, chatToken, replyLanguage: langs[0]! };

    // Row 2: a phone that opted out gets no message.
    if (await q.isOptedOut(db, s.tenant_id, s.phone_hash)) {
      const id = await q.createConversation(db, { ...base, state: 'opted_out', pendingField: null, nextAction: null, nextActionAt: null });
      return { conversationId: id, messages: [] };
    }
    // Row 3: the only NDR is closed.
    if (o.ndrClosed) {
      const id = await q.createConversation(db, { ...base, state: 'resolved', pendingField: null, nextAction: null, nextActionAt: null });
      return { conversationId: id, messages: await sendBot(db, id, [{ key: 'resolved.already', text: render('resolved.already', langs[0]!) }]) };
    }

    const openings = langs.map((lang) =>
      openingText({
        reason: s.reason_code, remark: s.courier_remark, lang, name: s.customer_name, brand: s.brand_name, item: s.item_name, cod: s.cod_amount,
        tone: s.tone, prepaid: s.allowed_actions.includes('prepaid'),
      }),
    );
    const key = openings[0]!.key;
    const text = openings.map((o) => o.text).join('\n\n');

    const remindAt = new Date(now().getTime() + s.remind_after_min * 60_000);
    const started = await db.begin(async (tx) => {
      const id = await q.createConversation(tx, {
        ...base, state: 'opening_sent', pendingField: s.reason_code === 'ADDRESS_ISSUE' ? 'address' : null,
        nextAction: 'remind', nextActionAt: remindAt,
      });
      return { conversationId: id, messages: await sendBot(tx, id, [{ key, text }]) };
    });
    timerSet(started.conversationId, remindAt);
    return started;
  }

  // Row 40: a test hook starts the same AWB again. Closes the chat, with no message.
  async function supersede(conversationId: string): Promise<void> {
    await queued(conversationId, async () => {
      const c = await q.chatContext(db, conversationId);
      if (!c || ['resolved', 'closed', 'opted_out'].includes(c.state)) return;
      assertMove(c.state as State, 'closed', 'superseded');
      await db.begin(async (tx) => {
        await q.closeOpenProposal(tx, c.id, 'replaced');
        await save(tx, { ...c, state: 'closed', close_reason: 'superseded', pending_field: null }, NO_TIMER);
        await q.insertEvent(tx, {
          tenantId: c.tenant_id, shipmentId: c.shipment_id, conversationId, type: 'conversation_closed', actor: 'agent', data: { reason: 'superseded' },
        });
      });
    });
  }

  // Section 3.7: the same AWB and key again gives the same chat while the customer has not written;
  // after that the old chat is superseded and a new one starts. One start per shipment at a time.
  function startForHook(o: { tenantId: string; shipmentId: string; ndrId: string; ndrClosed: boolean }) {
    return queued(`start:${o.shipmentId}`, async () => {
      const last = await q.latestConversation(db, o.shipmentId);
      if (last && last.source === 'eval' && last.ndr_id === o.ndrId && !last.customer_wrote && last.close_reason !== 'superseded') {
        return { conversationId: last.id, messages: await q.openingText(db, last.id) };
      }
      for (const id of await q.liveConversations(db, o.shipmentId)) await supersede(id);
      return startConversation({ ...o, source: 'eval' });
    });
  }

  return {
    startConversation, startForHook, handleCustomerMessage, onTimer, onWritesSettled,
    takeOver, handBack, opsAction, pincodeCheck, closeByOps, settleWrite,
  };
}

export type Engine = ReturnType<typeof createEngine>;
