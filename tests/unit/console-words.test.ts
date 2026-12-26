// The console's timeline in plain words, its times, and the filters in the page address (sections 10.1, 10.3, 10.4).
import { describe as group, expect, it } from 'vitest';
import { STATES } from '../../src/chat/states.ts';
import { apiQuery, viewOf, withFilter } from '../../web/src/list-query.ts';
import type { TimelineEvent, Write } from '../../web/src/ops-api.ts';
import { answersOf, describe, statusOf } from '../../web/src/timeline-text.ts';
import { NO_DATA, rateText, rupeesText, spanText } from '../../web/src/metrics-text.ts';
import { leaveQuestion, needsActionHint } from '../../web/src/takeover-text.ts';
import { ago, changeText, fullTime, handledBy, SOURCE, STATE } from '../../web/src/words.ts';

const event = (type: string, o: Partial<TimelineEvent> = {}): TimelineEvent => ({ id: '1', type, actor: 'agent', by: null, at: '2026-12-24T04:30:00Z', data: {}, write: null, text: null, ...o });
const write = (o: Partial<Write> = {}): Write => ({
  id: 'abcd1234', kind: 'reattempt', body: { date: '2026-12-24', slot: 'evening' }, status: 'confirmed', attempts: 1, confirmed_by: 'response',
  last_http: null, last_error: null, next_attempt_at: null, created_at: '', finished_at: null, ...o,
});

group('timeline', () => {
  it('says what happened, with the words of the customer or the question', () => {
    const q = 'Shall I book delivery for tomorrow, Thu 24 Dec, evening? Reply YES to confirm.';
    expect(describe(event('customer_confirmed', { text: q }))).toEqual({ title: 'Customer said yes to', quote: q });
    expect(describe(event('handed_to_ops', { data: { reason: 'no_reply' } }))).toEqual({ title: 'Passed to a person', note: 'No reply after reminder', tone: 'red' });
    expect(describe(event('message_sent', { actor: 'human', by: 'Asha', text: 'Hello' })).title).toBe('Asha wrote');
    expect(describe(event('message_sent', { data: { template_key: 'reminder' } })).title).toBe('Bot sent the one reminder');
    expect(describe(event('proposal_made', { actor: 'human', by: 'Asha', data: { kinds: ['rto'] } }))).toEqual({ title: 'Asha entered a change', note: 'Return to sender' });
    expect(changeText(write())).toBe('Re-attempt, Thu 24 Dec, evening');
  });

  it('never shows a code: every event type of section 4.5 has its own words', () => {
    const types = ['ndr_received', 'message_sent', 'message_received', 'message_read', 'proposal_made', 'customer_confirmed', 'customer_declined', 'tms_write_started',
      'tms_write_retry', 'tms_write_confirmed', 'tms_write_rejected', 'tms_write_failed', 'tms_write_cancelled', 'tms_readback', 'handed_to_ops', 'human_took_over',
      'human_handed_back', 'phone_viewed', 'reply_dropped', 'customer_opted_out', 'conversation_closed', 'conversation_reopened'];
    for (const type of types) expect([type, describe(event(type)).title.toLowerCase()]).not.toEqual([type, type.replaceAll('_', ' ')]);
    const data = { attempt: 1, reason: 'OTHER', how: 'poll', try: 2, status: 422, code: 'BAD' };
    for (const type of types) expect(JSON.stringify(describe(event(type, { data })))).not.toMatch(/_|undefined|null/);
    for (const state of STATES) expect(STATE[state]).toBeDefined();
  });

  it('the TMS answer of each try, in order', () => {
    const retry = (reason: string | null, w = 'abcd1234') => event('tms_write_retry', { write: w, data: { try: 2, reason } });
    expect(answersOf(write(), [])).toEqual(['HTTP 200']);
    expect(answersOf(write({ confirmed_by: 'retry' }), [retry('timeout'), retry('500 server'), retry('x', 'other123')])).toEqual(['timeout', 'HTTP 500', 'HTTP 200']);
    expect(answersOf(write({ status: 'rejected', confirmed_by: null, last_http: 422, last_error: 'BAD_DATE' }), [])).toEqual(['HTTP 422 BAD_DATE']);
    expect(answersOf(write({ status: 'queued', confirmed_by: null }), [])).toEqual([]);
  });

  it('a booking that was never sent, because its time had passed, is not shown as refused by the TMS', () => {
    const late = write({ status: 'rejected', attempts: 0, confirmed_by: null, last_error: 'DATE_PASSED' });
    expect(statusOf(late).label).toBe('Not sent, too late for that time');
    expect(statusOf(write({ status: 'rejected', last_http: 422, last_error: 'BAD_DATE' })).label).toBe('Refused by the TMS');
    expect(answersOf(late, [])).toEqual([]);
    expect(describe(event('tms_write_rejected', { actor: 'worker', data: { code: 'DATE_PASSED' } }))).toEqual({ title: 'Not sent: the booked time had already passed' });
  });
});

group('source', () => {
  it('a demo chat is called simulated', () => {
    expect(SOURCE).toEqual({ live: 'Live', demo: 'Demo (simulated)', eval: 'Test hook' });
  });
});

group('handled by', () => {
  it('a chat that needs a person and has none is handled by nobody yet, not by the bot', () => {
    expect(handledBy({ state: 'needs_human', mode: 'agent', holder: null })).toBe('Nobody yet');
    expect(handledBy({ state: 'needs_human', mode: 'human', holder: 'Asha' })).toBe('Asha');
    expect(handledBy({ state: 'collecting', mode: 'agent', holder: null })).toBe('Bot');
    expect(handledBy({ state: 'collecting', mode: 'human', holder: 'Asha' })).toBe('Asha');
  });
});

group('times and changes', () => {
  it('"12 min ago", with the full Indian time', () => {
    const at = (min: number) => Date.parse('2026-12-24T04:30:00Z') + min * 60_000;
    const iso = '2026-12-24T04:30:00Z';
    expect([0, 12, 75, 60 * 49].map((m) => ago(iso, at(m)))).toEqual(['just now', '12 min ago', '1 h 15 min ago', '2 d 1 h ago']);
    expect(ago(iso, at(-3))).toBe('just now');
    expect(fullTime(iso)).toMatch(/^24 Dec 2026,? (?:at )?10:00 am, Indian time$/);
  });

  it('an address change without a landmark has no gap', () => {
    expect(changeText({ kind: 'address', body: { line1: 'B-17, Green Park', landmark: '', city: 'Delhi', pincode: '110016' } })).toBe('New address: B-17, Green Park, Delhi, 110016');
  });
});

group('filters in the address', () => {
  const p = (s: string) => new URLSearchParams(s);
  it('nothing in the address is "Needs a person"; each view and filter reaches the API', () => {
    expect(apiQuery(p(''))).toBe('needs_human=true');
    expect(apiQuery(p('view=all&reason=ADDRESS_ISSUE&q=DLV&page=2&junk=1'))).toBe('reason=ADDRESS_ISSUE&q=DLV&page=2');
    expect(apiQuery(p('view=closed'))).toBe(p('state=closed,opted_out').toString());
    expect(viewOf(p('view=nonsense'))).toBe('needs');
  });

  it('a changed filter goes to page 1; a state opens "All"; a view drops the state', () => {
    expect(withFilter(p('view=active&page=3'), 'reason', 'OTHER').toString()).toBe('view=active&reason=OTHER');
    expect(withFilter(p(''), 'state', 'resolved').toString()).toBe('state=resolved&view=all');
    expect(withFilter(p('view=all&state=resolved&brand=boat'), 'view', 'needs').toString()).toBe('brand=boat');
    expect(withFilter(p('page=2'), 'page', '3').toString()).toBe('page=3');
  });
});

group('metrics', () => {
  it('a missing number is "No data yet", never 0, NaN or null; a real zero is shown', () => {
    expect([rateText(null), spanText(null), rupeesText(null)]).toEqual([NO_DATA, NO_DATA, NO_DATA]);
    expect([rateText(Number.NaN), spanText(Number.NaN), rupeesText(Number.POSITIVE_INFINITY)]).toEqual([NO_DATA, NO_DATA, NO_DATA]);
    expect([rateText(0), rateText(28.6), rateText(100)]).toEqual(['0%', '28.6%', '100%']);
    expect([spanText(0.4), spanText(30), spanText(95.5), spanText(1500)]).toEqual(['under 1 min', '30 min', '1 h 36 min', '1 d 1 h']);
    expect([rupeesText(0), rupeesText(1.14), rupeesText(0.1)]).toEqual(['₹0.00', '₹1.14', '₹0.10']);
  });
});

group('leaving a chat after a takeover (a real one promised Monday and booked nothing)', () => {
  const held = { mode: 'human', held_by_me: true, holder: 'Asha', unchanged_since_takeover: true, booking: null } as const;

  it('asks before Hand back and Close when the TMS confirmed nothing since', () => {
    expect(leaveQuestion(held, 'Hand back')).toBe('Nothing has been changed in the TMS since you took over. Hand back anyway?');
    expect(leaveQuestion(held, 'Close the chat')).toBe('Nothing has been changed in the TMS since you took over. Close the chat anyway?');
    expect(leaveQuestion({ ...held, held_by_me: false }, 'Hand back')).toBe('Nothing has been changed in the TMS since Asha took over. Hand back anyway?');
  });

  it('does not ask after a confirmed change, or when the bot has the chat', () => {
    expect(leaveQuestion({ ...held, unchanged_since_takeover: false }, 'Hand back')).toBeNull();
    expect(leaveQuestion({ ...held, mode: 'agent', held_by_me: false, holder: null }, 'Close the chat')).toBeNull();
  });

  it('the hint at the reply box is for the holder of a chat with no booking', () => {
    expect(needsActionHint(held)).toBe('Your message does not book anything. Use the actions on the right.');
    expect(needsActionHint({ ...held, booking: { date: '2026-12-28', slot: 'morning' } })).toBeNull();
    expect(needsActionHint({ ...held, held_by_me: false })).toBeNull();
  });
});
