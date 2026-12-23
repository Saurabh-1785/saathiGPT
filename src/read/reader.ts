// Reads one customer message (section 7.1). Only this file decides whether text may go to the LLM.
//   1. STOP rules: opt out or ask. No LLM.
//   2. The address detector finds something: the local reader handles the whole message. No LLM.
//   3. The chat waits for an address part: local reader. No LLM.
//   4. Plain yes, no, HELP or a bare slot word: handled in code. No LLM.
//   5. Anything else: mask, then the LLM. With no LLM, or no answer from it, the local reader.
import type { LlmAnswer, LlmCall } from '../llm/client.ts';
import type { PromptFacts } from '../llm/prompt.v1.ts';
import { detectAddress, type ParsedAddress } from './address.ts';
import { readLocal } from './local.ts';
import { maskText, type MaskedText } from './mask.ts';
import { checkStop, type StopResult } from './stop.ts';
import * as W from './words.ts';

export type Intent =
  | 'confirm_yes' | 'confirm_no' | 'reschedule' | 'wants_delivery' | 'fix_address' | 'pay_online' | 'refuse'
  | 'opt_out' | 'stop_or_cancel_unclear' | 'ask_money' | 'want_human' | 'already_received' | 'courier_never_came'
  | 'ask_order' | 'abuse' | 'off_topic' | 'greeting' | 'unclear';

export type Weekday = 'sunday' | 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday';

// Section 7.6. `any` and `now` days and the `any` slot come only from the local reader.
export type ReadResult = {
  source: 'code' | 'llm' | 'local';
  language: 'en' | 'hinglish' | 'hi' | 'ta' | 'other' | 'unclear';
  intents: Intent[];
  day: { type: 'none' | 'offset' | 'weekday' | 'calendar' | 'any' | 'now'; offsetDays?: number; weekday?: Weekday; dayOfMonth?: number; month?: number };
  slot: 'none' | 'morning' | 'afternoon' | 'evening' | 'any';
  hourFrom?: number;
  hourTo?: number;
  rtoReason: 'none' | 'not_ordered' | 'does_not_want' | 'other';
  address?: ParsedAddress; // local reader only
  altPhone?: string; // local reader only
  addressPresent?: boolean; // LLM only
  confidence: 'high' | 'low';
};

// addressChat: the NDR's reason is ADDRESS_ISSUE, so any address in a reply is a new address.
// deadlineAt and llmFacts are only for the LLM: the time the request must end, and the chat facts for the prompt.
export type ReadContext = {
  customerNames: string[];
  pendingField?: string | null;
  addressChat?: boolean;
  deadlineAt?: number;
  llmFacts?: () => Promise<PromptFacts>;
};

// The LLM client (src/llm/), null when LLM_MODEL=off. Its result is null when it gives no usable answer.
export type LlmReader = (masked: MaskedText, ctx: ReadContext) => Promise<LlmAnswer>;

export type Read = {
  route: 'stop' | 'local' | 'code' | 'llm';
  stop: StopResult;
  // Saved as messages.has_address: such a message is never sent to an LLM, now or as history.
  hasAddress: boolean;
  // The LLM said an address was there that the detector missed (the console counts these).
  possibleAddressLeak: boolean;
  // For messages.body_masked.
  masked: MaskedText;
  result: ReadResult;
  // A call made to the LLM, for llm_calls, even if it failed.
  llmCall: LlmCall | null;
};

const ADDRESS_FIELDS = new Set(['line1', 'landmark', 'pincode', 'address', 'pincode_city']);
const PARTICLES = /(?:\s+(?:ko|mein|me|को|में|please|pls|plz))*[ .!।]*$/iu;

// A message that is only a slot word, like "shaam" or "மாலை".
function isBareSlot(text: string): boolean {
  const rest = text.replace(PARTICLES, '');
  return W.SLOT_WORDS.some(([, re]) => {
    const m = re.exec(rest);
    return m !== null && m.index === 0 && m[0].length === rest.length;
  });
}

function isPlain(text: string): boolean {
  return W.isPlainYes(text) || W.NO.test(text) || W.HELP.test(text) || isBareSlot(text);
}

export async function readMessage(text: string, ctx: ReadContext, llm: LlmReader | null): Promise<Read> {
  const masked = maskText(text, ctx.customerNames);
  const normal = W.normalize(text);
  const detected = detectAddress(normal);
  const local = (hasAddress: boolean, leak = false, llmCall: LlmCall | null = null): Read => ({
    route: 'local', stop: 'none', hasAddress, possibleAddressLeak: leak, masked, llmCall,
    result: readLocal(normal, { pendingField: ctx.pendingField, addressChat: ctx.addressChat }),
  });

  const stop = checkStop(normal);
  if (stop !== 'none') {
    const result = readLocal(normal, {});
    return {
      route: 'stop', stop, hasAddress: detected, possibleAddressLeak: false, masked, llmCall: null,
      result: { ...result, source: 'code', intents: [stop === 'opt_out' ? 'opt_out' : 'stop_or_cancel_unclear'], confidence: 'high' },
    };
  }

  if (detected || ADDRESS_FIELDS.has(ctx.pendingField ?? '')) return local(true);

  if (isPlain(normal)) {
    return { route: 'code', stop, hasAddress: false, possibleAddressLeak: false, masked, llmCall: null, result: { ...readLocal(normal, {}), source: 'code' } };
  }

  if (llm) {
    const { result, call } = await llm(masked, ctx);
    if (result?.addressPresent) return local(true, true, call);
    if (result) return { route: 'llm', stop, hasAddress: false, possibleAddressLeak: false, masked, llmCall: call, result };
    return local(false, false, call);
  }
  return local(false);
}
