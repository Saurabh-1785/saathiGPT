// Sends 10 different masked messages to Sarvam at the same time (section 15.6), because the
// automated tests may run in parallel. Prints each status, the 429s and the slowest answer.
// No cache: every call is real and costs about ₹0.005. Run: node --env-file=.env scripts/llm-burst.ts
import { costInr } from '../src/llm/client.ts';
import { PROMPT_VERSION, SYSTEM_PROMPT, userMessage } from '../src/llm/prompt.v1.ts';
import { createSarvam } from '../src/llm/providers/sarvam.ts';
import { LABEL_SCHEMA, parseLabels } from '../src/llm/schema.ts';
import { maskText } from '../src/read/mask.ts';

const MESSAGES = [
  'tmrw once the kids are back from school',
  'my brother will collect it, he is free after his shift',
  'kal jab bachche school se aa jaayein tab',
  'पापा घर पर होंगे, उन्हें दे देना',
  'நாளைக்கு பசங்க ஸ்கூல்ல இருந்து வந்த பிறகு',
  'can it come the day my wife is home, she works till 4',
  'OTP is 4829, will that help?',
  'bhai jaldi karo yaar, kab tak wait karun',
  'is this the same order I placed last week?',
  'mujhe ab yeh nahi lena, kisi aur ko de do',
];

const model = process.env.LLM_MODEL?.startsWith('sarvam-') ? process.env.LLM_MODEL : 'sarvam-105b-conversations';
const apiKey = process.env.SARVAM_API_KEY;
if (!apiKey) {
  process.stderr.write('SARVAM_API_KEY is not set.\n');
  process.exit(1);
}
const prices = process.env.LLM_PRICES_JSON ? JSON.parse(process.env.LLM_PRICES_JSON) : { in: 10, cached: 0.25, out: 25 };
const sarvam = createSarvam({ apiKey, model });
const facts = { reasonCode: 'CUSTOMER_NOT_REACHABLE', itemName: 'Earbuds', brand: 'boAt', lastQuestion: 'day and slot', proposalSummary: null, history: [] };

const t0 = performance.now();
const results = await Promise.all(MESSAGES.map(async (text, i) => {
  const start = performance.now();
  const reply = await sarvam.complete({ system: SYSTEM_PROMPT, user: userMessage(facts, maskText(text, [])), schema: LABEL_SCHEMA, timeoutMs: 6000 });
  const ms = Math.round(performance.now() - start);
  if (reply.kind !== 'ok') return { i, ms, status: reply.kind === 'timeout' ? 'timeout' : `http ${reply.status}`, inr: 0, valid: false };
  return { i, ms, status: 'ok', inr: costInr(reply.usage, prices), valid: parseLabels(reply.content) !== null, usage: reply.usage };
}));
const wall = Math.round(performance.now() - t0);

process.stdout.write(`Model ${model}, prompt ${PROMPT_VERSION}, 10 calls at once, ${wall} ms in all.\n`);
for (const r of results) {
  process.stdout.write(`  ${r.i + 1}. ${r.status}, ${r.ms} ms, valid labels ${r.valid}, ₹${r.inr.toFixed(5)}${'usage' in r ? `, tokens ${r.usage!.input} in (${r.usage!.cached} cached) ${r.usage!.output} out` : ''}\n`);
}
const slowest = results.reduce((a, b) => (b.ms > a.ms ? b : a));
process.stdout.write(`429s: ${results.filter((r) => r.status === 'http 429').length}. Other failures: ${results.filter((r) => r.status !== 'ok' && r.status !== 'http 429').length}. Slowest: call ${slowest.i + 1}, ${slowest.ms} ms. Spent ₹${results.reduce((a, r) => a + r.inr, 0).toFixed(4)}.\n`);
