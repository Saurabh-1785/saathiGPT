// A wrong input is said at its own field, on the chat page and in every console form, and never looks
// like a lost connection. The server names the field (`error.fields`); the pages look it up in api.ts.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fieldError, HttpError, isTooLong } from '../web/src/api.ts';
import { Failed, problemText } from '../web/src/components/ui.tsx';
import { makeOpsApp, type Who } from './ops-app.ts';

let w: Awaited<ReturnType<typeof makeOpsApp>>;
let asha: Who;
beforeEach(async () => {
  w = await makeOpsApp();
  asha = await w.user('Asha', 'admin');
});
afterEach(() => w.end());

const NO_ANSWER = /connection|no answer/i;
// The error as the page gets it.
async function sent(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object): Promise<HttpError> {
  const res = await w.app.inject({ method, url, headers: { 'x-requested-with': 'ops', cookie: asha.cookie }, ...(payload ? { payload } : {}) });
  const { error } = res.json();
  return new HttpError(res.statusCode, error.code, error.message, error.fields);
}

describe('console forms: a 400 names the field, in plain words', () => {
  async function held() {
    const c = await w.chat();
    await w.call(asha, 'POST', `/conversations/${c.id}/takeover`);
    return `/api/ops/conversations/${c.id}`;
  }

  it('the actions of a chat', async () => {
    const chat = await held();
    const address = { kind: 'address', line1: 'Flat 1, Test Road', landmark: '', pincode: '400001' };
    const book = { kind: 'reattempt', date: '2026-12-24', slot: 'morning' };
    for (const [body, field, text] of [
      [{ ...address, line1: '  ' }, 'line1', /address/i],
      [{ ...address, line1: 'x'.repeat(201) }, 'line1', /200/],
      [{ ...address, landmark: 'x'.repeat(201) }, 'landmark', /200/],
      [{ ...book, date: 'soon' }, 'date', /day/i],
      [{ ...book, slot: 'night' }, 'slot', /slot/i],
      [{ ...book, note: 'x'.repeat(201) }, 'note', /200/],
      [{ kind: 'rto', reason: 'because' }, 'reason', /reason/i],
    ] as const) {
      const e = await sent('POST', `${chat}/actions`, body);
      expect([e.status, Object.keys(e.fields)]).toEqual([400, [field]]);
      expect(fieldError(e, field)).toMatch(text);
      expect(fieldError(e, field)).not.toMatch(/expected|received|invalid/i);
    }
    // Refused by a rule (422): also at the field.
    expect(fieldError(await sent('POST', `${chat}/actions`, { ...address, pincode: '12' }), 'pincode')).toMatch(/6 digits/);
    expect(fieldError(await sent('POST', `${chat}/actions`, { ...book, date: '2026-12-27' }), 'date')).toMatch(/not a Sunday/);
    expect(w.fake.requests.filter((r) => r.method === 'POST')).toEqual([]);
  });

  it('the reply box, Close chat and the note on the TMS problems page', async () => {
    const chat = await held();
    expect(fieldError(await sent('POST', `${chat}/messages`, { text: 'x'.repeat(2001) }), 'text')).toMatch(/2,000/);
    expect(fieldError(await sent('POST', `${chat}/messages`, { text: 'I will give you a refund' }), 'text')).toMatch(/refund/);
    expect(fieldError(await sent('POST', `${chat}/close`, { note: ' ' }), 'note')).toMatch(/write a note/i);
    const settle = `/api/ops/writes/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}/settle`;
    expect(fieldError(await sent('POST', settle, { in_tms: true, note: 'x'.repeat(501) }), 'note')).toMatch(/500/);
  });

  it('Brands, sign-in and the days of the metrics', async () => {
    const c = await w.chat();
    const [brand] = await w.db<Record<string, any>>`select key, auto_contact, tone, allowed_actions, languages, remind_after_min, handoff_after_min from brands limit 1`;
    const { key, ...settings } = brand!;
    expect(c.id).toBeDefined();
    const e = await sent('PUT', `/api/ops/brands/${key}`, { ...settings, remind_after_min: 0, handoff_after_min: 2000 });
    expect(Object.keys(e.fields).sort()).toEqual(['handoff_after_min', 'remind_after_min']);
    expect(fieldError(e, 'remind_after_min')).toMatch(/1 to 1,440/);

    const login = await sent('POST', '/api/auth/login', { email: ' ', password: '' });
    expect([login.status, fieldError(login, 'email'), fieldError(login, 'password')]).toEqual([400, expect.stringMatching(/email/i), expect.stringMatching(/password/i)]);

    const days = await sent('GET', '/api/ops/metrics?from=2026-12-24&to=2026-12-20');
    expect([days.status, fieldError(days, 'from')]).toEqual([400, 'The first day is after the last day.']);
    expect(fieldError(await sent('GET', '/api/ops/metrics?to=20261-01-01'), 'to')).toMatch(/day/i);
  });
});

describe('what the page says', () => {
  it('only a request with no answer is about the connection', async () => {
    expect(problemText(new HttpError(0, 'offline', 'x'))).toMatch(NO_ANSWER);
    for (const e of [new HttpError(400, 'invalid_request', 'Missing or not valid: note.'), new HttpError(413, 'body_too_large', 'The body is over the size limit.')]) {
      expect(problemText(e)).not.toMatch(NO_ANSWER);
    }
    expect(problemText(new HttpError(413, 'body_too_large', 'The body is over the size limit.'))).toMatch(/too long/);
  });

  it('a wrong filter in the address is not "Could not load", and has no Try again', async () => {
    const page = (error: unknown) => renderToStaticMarkup(createElement(Failed, { what: 'conversations', error, onRetry: () => {} }));
    const wrong = page(await sent('GET', '/api/ops/conversations?state=nonsense'));
    expect(wrong).toMatch(/filter/i);
    expect(wrong).not.toMatch(/Could not load|Try again|connection/);
    expect(page(new HttpError(500, 'internal_error', 'Something went wrong.'))).toMatch(/Could not load conversations.*Try again/);
  });
});

describe('the chat page', () => {
  it('a message that is too long is told apart from one that was not sent', async () => {
    const c = await w.chat();
    const [row] = await w.db<{ chat_token: string }>`select chat_token from conversations where id = ${c.id}`;
    const post = (text: string) => sent('POST', `/api/chat/${row!.chat_token}/messages`, { text, client_msg_id: 'c-1' });
    // 1,500 Hindi letters are under 2,000 characters but over the 4 KB body limit (section 9.1).
    const [hindi, english] = [await post('क'.repeat(1500)), await post('x'.repeat(2001))];
    expect([hindi.status, english.status]).toEqual([413, 400]);
    expect([hindi, english].map(isTooLong)).toEqual([true, true]);
    for (const status of [0, 404, 409, 429, 500, 502]) expect(isTooLong(new HttpError(status, 'x', 'x'))).toBe(false);
    expect(isTooLong(new TypeError('x'))).toBe(false);
  });
});

it('the test hooks keep the exact error shape of section 9.1', async () => {
  for (const [url, payload] of [['/api/eval/conversations', {}], ['/api/eval/conversations', { awb: '', tms_api_key: 'k' }]] as const) {
    const res = await w.app.inject({ method: 'POST', url, payload });
    expect(res.statusCode).toBe(400);
    expect(Object.keys(res.json().error).sort()).toEqual(['code', 'message']);
  }
});
