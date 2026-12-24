// The example replies on /demo (web/src/demo-examples.ts): each one, typed by a judge as the
// customer's first answer, must reach a confirmation with the right action. Sandbox customers are
// in Mumbai (docs/tms-findings.md, check 11). The examples that name a day are tried on every
// weekday, because "tomorrow" is sometimes a Sunday.
import { afterEach, describe, expect, it } from 'vitest';
import { DEMO_LANGUAGES, DEMO_REASONS, exampleReply, MUMBAI_PINCODE } from '../web/src/demo-examples.ts';
import { makeWorld } from './world.ts';

let w: Awaited<ReturnType<typeof makeWorld>> | undefined;
afterEach(async () => {
  await w?.end();
  w = undefined;
});

const KIND = {
  CUSTOMER_NOT_REACHABLE: 'reattempt',
  FUTURE_DELIVERY_REQUESTED: 'reattempt',
  ADDRESS_ISSUE: 'address',
  COD_NOT_READY: 'prepaid',
  CUSTOMER_REFUSED: 'rto',
} as const;

// 2026-12-20 is a Sunday.
const days = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ weekday: d, now: `2026-12-${20 + d}T10:00:00+05:30` }));

describe('/demo example replies', () => {
  for (const reason of DEMO_REASONS) {
    for (const lang of DEMO_LANGUAGES) {
      const when = KIND[reason] === 'reattempt' ? days : [days[3]!];
      it(`${reason}, language ${lang ?? 'not set'}: one reply reaches a confirmation`, async () => {
        for (const day of when) {
          w = await makeWorld({ now: day.now });
          const c = await w.chat({ brand: 'Wakefit', city: 'Mumbai', pincode: '400001', reason, language: lang });
          const text = exampleReply(reason, lang, day.weekday);
          await c.say(text);
          expect((await c.conv()).state, `${text} (weekday ${day.weekday})`).toBe('confirming');
          const p = await c.proposal();
          expect(p!.actions.map((a) => a.kind)).toContain(KIND[reason]);
          if (reason === 'ADDRESS_ISSUE') expect(p!.actions[0]!.body).toMatchObject({ pincode: MUMBAI_PINCODE, city: 'Mumbai' });
          await w.end();
          w = undefined;
        }
      }, 60_000);
    }
  }
});
