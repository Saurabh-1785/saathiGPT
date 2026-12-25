// The LLM client (sections 7.7 to 7.9): one labelling call per message, a 6-second timeout and
// no retry, a pause after repeated failures, a rate guard, the daily cap, the answer cache and
// the cost record. When it gives no answer, the reader uses the local reader. Customers never see an error.
import { createHash } from 'node:crypto';
import { istDate, now } from '../clock.ts';
import type { Config } from '../config.ts';
import { log } from '../log.ts';
import type { MaskedText } from '../read/mask.ts';
import type { LlmReader, ReadContext, ReadResult } from '../read/reader.ts';
import { PROMPT_VERSION, SYSTEM_PROMPT, userMessage, type PromptFacts } from './prompt.v1.ts';
import { createFakeLlm } from './providers/fake.ts';
import { createSarvam } from './providers/sarvam.ts';
import { LABEL_SCHEMA, parseLabels, toReadResult, type Labels } from './schema.ts';

export type Usage = { input: number; cached: number; output: number };

export type ProviderReply =
  | { kind: 'ok'; content: string; refusal: string | null; usage: Usage }
  | { kind: 'http_error'; status: number } // status 0: no answer at all
  | { kind: 'timeout' };

export type Provider = {
  name: string;
  model: string;
  complete(req: { system: string; user: string; schema: object; timeoutMs: number }): Promise<ProviderReply>;
};

// One row of llm_calls, without the conversation and message, which the engine adds.
export type LlmCall = {
  provider: string;
  model: string;
  promptVersion: string;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costInr: number;
  latencyMs: number;
  result: 'ok' | 'timeout' | 'http_error' | 'bad_json' | 'refused';
};

export type Skip = 'deadline' | 'credit' | 'cap' | 'paused' | 'rate';

export type LlmAnswer = {
  result: ReadResult | null;
  call: LlmCall | null;
  labels?: Labels; // the model's own answer, before the 8.1 rule
  cached?: boolean;
  skipped?: Skip;
};

export type CachedReply = { content: string; usage: Usage };
export type AnswerCache = { get(key: string): CachedReply | undefined; set(key: string, value: CachedReply): void };

export type Prices = { in: number; cached: number; out: number };

export type LlmClient = {
  read: LlmReader;
  // Today's spending found in llm_calls after a start (section 7.8, "Counting the cap").
  addSpent(inr: number): void;
  // `failuresLastHour`: calls that gave no usable answer, since the start of the app.
  status(): { model: string; off: Exclude<Skip, 'deadline' | 'rate'> | null; spentTodayInr: number; failuresLastHour: number };
};

const MIN_TIME_LEFT_MS = 10_000;
const WINDOW_MS = 60_000;
const MAX_FAILURES = 5;
const PAUSE_MS = 60_000;
const MAX_CALLS = 50;
// For a caller outside a chat, such as a script comparing readers.
const NO_FACTS: PromptFacts = { reasonCode: 'unknown', itemName: null, brand: 'unknown', lastQuestion: 'day and slot', proposalSummary: null, history: [] };

// Remembers the last `max` answers in memory.
export function memoryCache(max = 500): AnswerCache {
  const map = new Map<string, CachedReply>();
  return {
    get: (key) => map.get(key),
    set: (key, value) => {
      map.set(key, value);
      if (map.size > max) map.delete(map.keys().next().value!);
    },
  };
}

export function costInr(u: Usage, p: Prices): number {
  const inr = ((u.input - u.cached) * p.in + u.cached * p.cached + u.output * p.out) / 1e6;
  return Math.round(inr * 1e5) / 1e5;
}

export function cacheKey(model: string, user: string): string {
  return createHash('sha256').update(`${PROMPT_VERSION}\n${model}\n${user}`).digest('hex');
}

export function createLlmClient(o: {
  provider: Provider;
  prices: Prices;
  dailyCapInr: number;
  timeoutMs: number;
  cache?: AnswerCache;
  ms?: () => number; // a steady clock for the failure and rate windows
  beforeCall?: () => Promise<void>; // the eval waits here to stay under Sarvam's rate limit
}): LlmClient {
  const { provider, prices } = o;
  const ms = o.ms ?? (() => performance.now());
  const cache = o.cache ?? memoryCache();
  let failures: number[] = [];
  let hour: number[] = [];
  const lastHour = () => (hour = hour.filter((t) => t > now().getTime() - 60 * WINDOW_MS));
  let calls: number[] = [];
  let pausedUntil = -Infinity;
  let creditOut = false;
  let spent = { day: istDate(), inr: 0 };

  function today() {
    const day = istDate(now());
    if (spent.day !== day) spent = { day, inr: 0 };
    return spent;
  }

  function off(): Exclude<Skip, 'deadline' | 'rate'> | null {
    if (creditOut) return 'credit';
    if (today().inr >= o.dailyCapInr) return 'cap';
    if (ms() < pausedUntil) return 'paused';
    return null;
  }

  function noteFailure(): void {
    lastHour().push(now().getTime());
  }

  function failed(t: number): void {
    failures = failures.filter((x) => x > t - WINDOW_MS);
    failures.push(t);
    if (failures.length >= MAX_FAILURES) {
      pausedUntil = t + PAUSE_MS;
      failures = [];
      log.warn('llm_paused', { count: MAX_FAILURES });
    }
  }

  function answer(content: string, extra: Omit<LlmAnswer, 'result' | 'labels'>): LlmAnswer {
    const labels = parseLabels(content);
    return labels ? { ...extra, result: toReadResult(labels), labels } : { ...extra, result: null };
  }

  async function read(masked: MaskedText, ctx: ReadContext): Promise<LlmAnswer> {
    const skip = (skipped: Skip): LlmAnswer => ({ result: null, call: null, skipped });
    const reason = off();
    if (reason) return skip(reason);
    if (ctx.deadlineAt !== undefined && ctx.deadlineAt - now().getTime() < MIN_TIME_LEFT_MS) return skip('deadline');
    const facts = ctx.llmFacts ? await ctx.llmFacts() : NO_FACTS;
    const user = userMessage(facts, masked);
    const key = cacheKey(provider.model, user);
    const hit = cache.get(key);
    if (hit) return answer(hit.content, { call: null, cached: true });

    await o.beforeCall?.();
    const t = ms();
    calls = calls.filter((x) => x > t - WINDOW_MS);
    if (calls.length >= MAX_CALLS) return skip('rate');
    calls.push(t);

    const reply = await provider.complete({ system: SYSTEM_PROMPT, user, schema: LABEL_SCHEMA, timeoutMs: o.timeoutMs });
    const latencyMs = Math.round(ms() - t);
    const usage = reply.kind === 'ok' ? reply.usage : { input: 0, cached: 0, output: 0 };
    const cost = costInr(usage, prices);
    today().inr += cost;
    const call = (result: LlmCall['result']): LlmCall => ({
      provider: provider.name, model: provider.model, promptVersion: PROMPT_VERSION,
      inputTokens: usage.input, cachedTokens: usage.cached, outputTokens: usage.output, costInr: cost, latencyMs, result,
    });

    if (reply.kind !== 'ok') {
      noteFailure();
      if (reply.kind === 'http_error' && reply.status === 402) {
        creditOut = true;
        log.error('llm_credit_used_up', { status: 402 });
      } else {
        failed(ms());
      }
      const result = reply.kind === 'timeout' ? 'timeout' : 'http_error';
      log.warn('llm_failed', { code: result, status: reply.kind === 'http_error' ? reply.status : undefined, duration_ms: latencyMs });
      return { result: null, call: call(result) };
    }
    if (reply.refusal || !reply.content) {
      noteFailure();
      failed(ms());
      log.warn('llm_failed', { code: 'refused', duration_ms: latencyMs });
      return { result: null, call: call('refused') };
    }
    const a = answer(reply.content, { call: call('ok') });
    if (!a.result) {
      noteFailure();
      failed(ms());
      log.warn('llm_failed', { code: 'bad_json', duration_ms: latencyMs });
      return { result: null, call: call('bad_json') };
    }
    cache.set(key, { content: reply.content, usage });
    return a;
  }

  return {
    read,
    addSpent: (inr) => void (today().inr += inr),
    status: () => ({ model: provider.model, off: off(), spentTodayInr: today().inr, failuresLastHour: lastHour().length }),
  };
}

type LlmSettings = Pick<Config, 'LLM_MODEL' | 'SARVAM_API_KEY' | 'LLM_TIMEOUT_MS' | 'LLM_DAILY_CAP_INR' | 'LLM_PRICES_JSON'>;

// LLM_MODEL=off gives no client: the local reader reads every message.
export function llmFromConfig(c: LlmSettings, cache?: AnswerCache): LlmClient | null {
  if (c.LLM_MODEL === 'off') return null;
  const provider = c.LLM_MODEL === 'fake' ? createFakeLlm() : createSarvam({ apiKey: c.SARVAM_API_KEY, model: c.LLM_MODEL });
  return createLlmClient({ provider, prices: c.LLM_PRICES_JSON, dailyCapInr: c.LLM_DAILY_CAP_INR, timeoutMs: c.LLM_TIMEOUT_MS, ...(cache ? { cache } : {}) });
}
