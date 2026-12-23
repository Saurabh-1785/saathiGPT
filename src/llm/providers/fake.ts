// A fake model for tests and CI (LLM_MODEL=fake). By default it answers with the local
// reader's labels for the masked message, so the whole client path runs with no network.
import { readLocal } from '../../read/local.ts';
import type { Provider, ProviderReply } from '../client.ts';

type Request = { system: string; user: string; timeoutMs: number };

// The labels the local reader gives a message, in the model's JSON format.
export function labelsFor(message: string): string {
  const r = readLocal(message, {});
  const d = r.day;
  return JSON.stringify({
    language: r.language,
    intents: r.intents.slice(0, 4),
    day: {
      type: d.type,
      offset_days: d.offsetDays ?? null,
      weekday: d.weekday ?? 'none',
      day_of_month: d.dayOfMonth ?? null,
      month: d.month ?? null,
    },
    slot: r.slot,
    hour_from: r.hourFrom ?? null,
    hour_to: r.hourTo ?? null,
    rto_reason: r.rtoReason,
    address_present: false,
    confidence: r.confidence,
  });
}

function messageOf(user: string): string {
  return user.split('<customer_message>\n')[1]?.split('\n</customer_message>')[0] ?? '';
}

export function createFakeLlm(answer?: (user: string) => ProviderReply | Promise<ProviderReply>): Provider & { requests: Request[] } {
  const requests: Request[] = [];
  return {
    name: 'fake',
    model: 'fake',
    requests,
    async complete({ system, user, timeoutMs }) {
      requests.push({ system, user, timeoutMs });
      if (answer) return answer(user);
      const content = labelsFor(messageOf(user));
      return { kind: 'ok', content, refusal: null, usage: { input: Math.ceil((system.length + user.length) / 4), cached: 0, output: Math.ceil(content.length / 4) } };
    },
  };
}
