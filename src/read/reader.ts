// Reads one customer message (section 7.1). Only this file decides whether text may go to the LLM.
//   1. STOP rules: opt out or ask. No LLM.
//      Then "are you a bot?" is found in code and cut out (section 11.6). The rows below read the rest.
//   2. The address detector finds something: the local reader handles the whole message. No LLM.
//   3. The chat waits for an address part, the message says who somebody is, or it may hold a phone number
//      (10 digits in all, or 6 number words in a row): local reader. No LLM.
//   4. Plain yes, no, HELP or a bare slot word: handled in code. No LLM.
//   5. The local reader understands the message: its result. No LLM.
//   6. Anything else: mask, ask the LLM, and merge its answer into the local result.
//      With no LLM, or no answer from it, the local result as it is.
import type { LlmAnswer, LlmCall } from '../llm/client.ts';
import type { PromptFacts } from '../llm/prompt.v1.ts';
import { type Slot, slotFromTime } from '../rules/dates.ts';
import { mayHoldAddress, type ParsedAddress } from './address.ts';
import { withoutBotQuestion } from './bot-question.ts';
import { onlyKnownWords, readLocal } from './local.ts';
import { isIntroduction, maskText, type MaskedText } from './mask.ts';
import { mayHoldPhone } from './phone-number.ts';
import { checkStop, type StopResult } from './stop.ts';
import * as W from './words.ts';

export type Intent =
  | 'confirm_yes' | 'confirm_no' | 'reschedule' | 'wants_delivery' | 'fix_address' | 'pay_online' | 'refuse'
  | 'opt_out' | 'stop_or_cancel_unclear' | 'ask_money' | 'want_human' | 'already_received' | 'courier_never_came'
  | 'ask_order' | 'abuse' | 'off_topic' | 'greeting' | 'unclear'
  // Only from code, never from the LLM.
  | 'ask_bot';

export type Weekday = 'sunday' | 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday';

export type Rejected = { day?: ReadResult['day']; slot?: Slot };

// Section 7.6. `any` and `now` days and the `any` slot come only from the local reader.
export type ReadResult = {
  source: 'code' | 'llm' | 'local';
  language: 'en' | 'hinglish' | 'hi' | 'ta' | 'other' | 'unclear';
  intents: Intent[];
  day: { type: 'none' | 'offset' | 'weekday' | 'calendar' | 'any' | 'now'; offsetDays?: number; weekday?: Weekday; dayOfMonth?: number; month?: number };
  slot: 'none' | 'morning' | 'afternoon' | 'evening' | 'any';
  hourFrom?: number;
  hourTo?: number;
  // Days and times the customer said no to ("raat ko mat aana"); both in one entry: that time on that day.
  rejected?: Rejected[]; // local reader only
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
  // The message without "are you a bot?"; the whole message when it does not ask that.
  rest: string;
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

const DELIVERY_REQUEST = new Set<Intent>(['reschedule', 'wants_delivery']);
const NO_NEW_REQUEST = new Set<Intent>(['refuse', 'want_human', 'already_received']);
const hasWhen = (r: ReadResult) => r.day.type !== 'none' || r.slot !== 'none' || r.hourFrom !== undefined || r.hourTo !== undefined;

// Row 5: exactly one intent, nothing it needs is missing; or no word the local reader does not know.
export function localEnough(r: ReadResult, text: string): boolean {
  if (onlyKnownWords(text)) return true;
  if (r.intents.length !== 1 || r.intents[0] === 'unclear' || r.confidence !== 'high') return false;
  if (!DELIVERY_REQUEST.has(r.intents[0]!)) return true;
  return r.day.type !== 'none' && (r.slot !== 'none' || r.hourFrom !== undefined || r.hourTo !== undefined);
}

// Sarvam's answer without a day or time the local reader saw refused.
function withoutRejected(llm: ReadResult, rejected: Rejected[]): ReadResult {
  const { hourFrom, hourTo, ...rest } = llm;
  const slot = slotFromTime({ slot: llm.slot, hourFrom, hourTo });
  const noTime = rejected.some((r) => r.slot && (slot === 'any' || slot === r.slot));
  const noDay = rejected.some((r) => r.day && (llm.day.type === 'any' || JSON.stringify(r.day) === JSON.stringify(llm.day)));
  return { ...(noTime ? { ...rest, slot: 'none' as const } : llm), ...(noDay ? { day: { type: 'none' as const } } : {}) };
}

// Row 6, the four merge rules. Rule 3 (confirm_yes under section 8.1) is already applied to
// Sarvam's answer in src/llm/schema.ts; rule 4 (no answer) is in readMessage.
export function mergeReads(local: ReadResult, answer: ReadResult): ReadResult {
  const llm = local.rejected ? withoutRejected(answer, local.rejected) : answer;
  // Rule 2: already_received counts only when it is Sarvam's only intent.
  const llmIntents = llm.intents.length > 1 ? llm.intents.filter((i) => i !== 'already_received') : llm.intents;
  const known = local.intents.filter((i) => i !== 'unclear');

  // Rule 1: the local reader's values stay; Sarvam fills only what is empty.
  let intents: Intent[];
  if (known.length === 0) intents = llmIntents;
  else if (known.length === 1 && known[0] === 'confirm_yes' && local.intents.includes('unclear')) {
    // A yes the local reader was unsure of: plain only if Sarvam's answer is a plain yes (rule 3).
    intents = llmIntents.length === 1 && llmIntents[0] === 'confirm_yes' ? ['confirm_yes'] : local.intents;
  } else intents = local.intents;

  const merged: ReadResult = {
    ...local,
    source: 'llm',
    language: llm.language === 'unclear' || llm.language === 'other' ? local.language : llm.language,
    day: local.day.type !== 'none' ? local.day : llm.day,
    slot: local.slot !== 'none' ? local.slot : llm.slot,
    hourFrom: local.hourFrom ?? llm.hourFrom,
    hourTo: local.hourTo ?? llm.hourTo,
    rtoReason: local.rtoReason !== 'none' ? local.rtoReason : llm.rtoReason,
    addressPresent: false,
    confidence: known.length === 0 ? llm.confidence : local.confidence,
  };
  if (merged.hourFrom === undefined) delete merged.hourFrom;
  if (merged.hourTo === undefined) delete merged.hourTo;

  // A day or time that only Sarvam found is a request for it, unless the customer refused,
  // asked for a person or says the parcel already arrived.
  const filled = !hasWhen(local) && hasWhen(merged);
  if (filled && !intents.some((i) => DELIVERY_REQUEST.has(i) || NO_NEW_REQUEST.has(i))) {
    intents = [...intents.filter((i) => i !== 'unclear'), 'reschedule'];
  }
  return { ...merged, intents };
}

// Sections 8.7 and 11.5: the STOP rules found nothing, but Sarvam says opt_out. Opt out only when it
// is Sarvam's only intent, with high confidence; otherwise ask once. Read from Sarvam's own answer,
// because the merge keeps the local reader's intents.
function llmStop(r: ReadResult): StopResult {
  if (!r.intents.includes('opt_out')) return 'none';
  return r.intents.length === 1 && r.confidence === 'high' ? 'opt_out' : 'ask';
}

export async function readMessage(text: string, ctx: ReadContext, llm: LlmReader | null): Promise<Read> {
  const masked = maskText(text, ctx.customerNames);
  const normal = W.normalize(text);
  const rest = withoutBotQuestion(normal);
  if (rest === null) return { ...(await readRest(normal, masked, ctx, llm)), rest: text };

  // STOP comes first: it is looked for in the whole message, and in the rest ("are you a bot? stop").
  const stops = checkStop(normal) !== 'none';
  // While the bot waits for a landmark it takes any words for one. Next to this question only real parts count.
  const field = ctx.pendingField === 'landmark' || ctx.pendingField === 'line1' ? 'address' : ctx.pendingField;
  const read = stops ? await readRest(normal, masked, ctx, llm)
    : rest === '' ? nothingElse(masked)
    : await readRest(rest, maskText(rest, ctx.customerNames), { ...ctx, pendingField: field }, llm);
  // Beside the question a yes is no longer a plain yes, so it never confirms anything (section 8.1).
  const intents: Intent[] = read.stop === 'opt_out' ? read.result.intents : ['ask_bot', ...read.result.intents];
  return { ...read, masked, rest, result: { ...read.result, intents } };
}

function nothingElse(masked: MaskedText): Omit<Read, 'rest'> {
  const result: ReadResult = { source: 'code', language: 'unclear', intents: [], day: { type: 'none' }, slot: 'none', rtoReason: 'none', confidence: 'high' };
  return { route: 'code', stop: 'none', hasAddress: false, possibleAddressLeak: false, masked, llmCall: null, result };
}

// `masked` is all that may leave our server.
async function readRest(normal: string, masked: MaskedText, ctx: ReadContext, llm: LlmReader | null): Promise<Omit<Read, 'rest'>> {
  const detected = mayHoldAddress(normal);
  const localResult = () => readLocal(normal, { pendingField: ctx.pendingField, addressChat: ctx.addressChat });
  const local = (hasAddress: boolean, leak = false, llmCall: LlmCall | null = null, result = localResult()): Omit<Read, 'rest'> => ({
    route: 'local', stop: 'none', hasAddress, possibleAddressLeak: leak, masked, llmCall, result,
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

  const mine = localResult();
  if (!llm || isIntroduction(masked) || mayHoldPhone(normal) || localEnough(mine, normal)) return local(false, false, null, mine);

  const { result, call } = await llm(masked, ctx);
  if (result?.addressPresent) return local(true, true, call);
  if (result) {
    const merged = mergeReads(mine, result);
    return { route: 'llm', stop: llmStop(result), hasAddress: false, possibleAddressLeak: false, masked, llmCall: call, result: merged };
  }
  return local(false, false, call, mine);
}
