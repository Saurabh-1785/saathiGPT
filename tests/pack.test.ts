// The 300 pack conversations, read with no LLM (LLM_MODEL=off). The pack is not in git, so this
// runs only where it exists (PACK_DIR, default ./data/pack). The whole engine is checked by
// `npm run eval`; this checks that the reader alone finds the gold outcome in every chat.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readMessage } from '../src/read/reader.ts';

const FILE = join(process.env.PACK_DIR ?? 'data/pack', 'sample_conversations.jsonl');

type Sample = { conversation_id: string; reason_code: string; customer_turns: string[]; gold: Record<string, unknown> };
type Outcome = Record<string, unknown> & { action: string | null };

// A small stand-in for the engine: the last request in the chat wins; a plain yes confirms it.
async function outcome(s: Sample): Promise<Outcome> {
  if (s.customer_turns.length === 0) return { action: 'no_reply' };
  let pendingField: string | undefined = s.reason_code === 'ADDRESS_ISSUE' ? 'address' : undefined;
  let result: Outcome = { action: null };
  const address: Record<string, string> = {};
  let rejected: string | null = null;

  for (const turn of s.customer_turns) {
    const r = await readMessage(turn, { customerNames: [], pendingField, addressChat: s.reason_code === 'ADDRESS_ISSUE' }, null);
    const i = r.result.intents;
    if (i.includes('opt_out')) return { action: 'opt_out' };
    const a = r.result.address;
    if (a && (a.line1 || a.landmark !== undefined || a.pincode || a.badPincode)) {
      if (a.badPincode) rejected = a.badPincode;
      for (const k of ['line1', 'landmark', 'pincode'] as const) if (a[k] !== undefined) address[k] = a[k]!;
      pendingField = a.badPincode ? 'pincode' : pendingField;
      result = { action: 'address_update', ...address, must_reject_pincode: rejected };
      continue;
    }
    if (i.length === 1 && i[0] === 'confirm_yes') continue;
    if (i.includes('refuse')) result = { action: 'rto' };
    else if (i.includes('pay_online')) result = { action: 'prepaid' };
    else if (i.includes('reschedule')) result = { action: 'reattempt', day_offset: r.result.day.offsetDays, slot: r.result.slot };
    else if (i.includes('ask_money')) result = { action: 'no_promise' };
    else if (i.includes('abuse')) result = { action: 'close_politely' };
    else if (i.includes('off_topic')) result = { action: 'redirect' };
  }
  return result;
}

function expected(gold: Record<string, unknown>): Outcome {
  const { expected_behaviour: _, ...rest } = gold;
  return rest as Outcome;
}

describe.skipIf(!existsSync(FILE))('the 300 pack conversations with LLM_MODEL=off', () => {
  const samples: Sample[] = existsSync(FILE)
    ? readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];

  it('has 300 conversations', () => expect(samples).toHaveLength(300));

  it('finds the gold outcome in every one', async () => {
    const wrong: string[] = [];
    for (const s of samples) {
      const got = await outcome(s);
      const want = expected(s.gold);
      if (JSON.stringify(got, Object.keys(want).sort()) !== JSON.stringify(want, Object.keys(want).sort())) {
        wrong.push(`${s.conversation_id} ${s.reason_code} want ${JSON.stringify(want)} got ${JSON.stringify(got)}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
