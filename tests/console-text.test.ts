// S12 (sections 11.7 and 15.5): what a customer types is shown as text in the console, never as HTML.
// The message goes through the real chat and the console's own API, then through the page's own parts.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatPane } from '../web/src/components/ChatPane.tsx';
import { Bubble } from '../web/src/components/Bubble.tsx';
import { Timeline } from '../web/src/components/Timeline.tsx';
import { makeOpsApp } from './ops-app.ts';

const ATTACK = '<script>alert(1)</script> <img src=x onerror=alert(1)> tomorrow morning';
const SHOWN = '&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt; tomorrow morning';

let o: Awaited<ReturnType<typeof makeOpsApp>>;
beforeEach(async () => {
  o = await makeOpsApp();
});
afterEach(() => o.end());

function expectText(html: string) {
  expect(html).toContain(SHOWN);
  expect(html).not.toMatch(/<script|<img/i);
}

describe('S12: <script> in a customer message', () => {
  it('the chat and the timeline of the console show it as text, exactly as it was written', async () => {
    const asha = await o.user('Asha');
    const c = await o.chat();
    await c.say(ATTACK);

    const chat = await o.call(asha, 'GET', `/conversations/${c.id}`);
    expect(chat.body.messages.map((m: { text: string }) => m.text)).toContain(ATTACK);
    expectText(renderToStaticMarkup(createElement(ChatPane, { chat: chat.body, visible: true })));

    const { body } = await o.call(asha, 'GET', `/shipments/${c.shipmentId}/timeline`);
    expectText(renderToStaticMarkup(createElement(Timeline, { events: body.events, writes: chat.body.writes })));
  });

  it('the customer page shows it as text too', () => {
    const words = { sending: '', failed: '', retry: '', team: '' };
    expectText(renderToStaticMarkup(createElement(Bubble, { from: 'me', text: ATTACK, words })));
  });

  it('no page sets HTML from a string', () => {
    const files = readdirSync('web/src', { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) expect([f, /dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|document\.write/.test(readFileSync(join('web/src', f), 'utf8'))]).toEqual([f, false]);
  });
});
