// Section 7.1: the order of checks, and when the LLM may see a message.
import { describe, expect, it, vi } from 'vitest';
import type { MaskedText } from '../../src/read/mask.ts';
import { readMessage, type LlmReader, type ReadResult } from '../../src/read/reader.ts';

const llmAnswer: ReadResult = {
  source: 'llm', language: 'en', intents: ['reschedule'], day: { type: 'offset', offsetDays: 1 },
  slot: 'evening', rtoReason: 'none', confidence: 'high',
};

function spyLlm(answer: ReadResult | null = llmAnswer) {
  const seen: string[] = [];
  const llm: LlmReader = vi.fn(async (masked: MaskedText) => {
    seen.push(String(masked));
    return { result: answer, call: null };
  });
  return { llm, seen };
}

describe('7.1 order of checks', () => {
  it('1. STOP: opt out, no LLM', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('STOP', { customerNames: [] }, llm);
    expect(r.route).toBe('stop');
    expect(r.stop).toBe('opt_out');
    expect(r.result.intents).toEqual(['opt_out']);
    expect(seen).toEqual([]);
  });

  it('1. STOP "ask" becomes stop_or_cancel_unclear, no LLM', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('mat bhejo', { customerNames: [] }, llm);
    expect(r.result.intents).toEqual(['stop_or_cancel_unclear']);
    expect(seen).toEqual([]);
  });

  it('2. an address: the local reader handles the whole message, the LLM never sees it', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('Flat 302, Shanti Apartments, near SBI ATM, 560038, kal shaam', { customerNames: [] }, llm);
    expect(r.route).toBe('local');
    expect(r.hasAddress).toBe(true);
    expect(r.result).toMatchObject({ source: 'local', address: { pincode: '560038' }, day: { offsetDays: 1 }, slot: 'evening' });
    expect(seen).toEqual([]);
  });

  it('3. waiting for an address part: local, even with no keyword', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('Lajpat, second lane', { customerNames: [], pendingField: 'address' }, llm);
    expect(r.route).toBe('local');
    expect(r.hasAddress).toBe(true);
    expect(seen).toEqual([]);
  });

  it.each(['yes', 'nahi', 'HELP', 'shaam', 'மாலை'])('4. plain yes, no, HELP or a bare slot word is handled in code: %j', async (t) => {
    const { llm, seen } = spyLlm();
    const r = await readMessage(t, { customerNames: [] }, llm);
    expect(r.route).toBe('code');
    expect(r.result.source).toBe('code');
    expect(seen).toEqual([]);
  });

  it('5. anything else is masked, then sent to the LLM', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('Kavya here, call 9876543210, send it day after tomorrow', { customerNames: ['Kavya Sharma'] }, llm);
    expect(r.route).toBe('llm');
    expect(r.result.source).toBe('llm');
    expect(seen).toEqual(['[NAME_1] here, call [PHONE_1], send it day after tomorrow']);
  });

  it('5. with no LLM (LLM_MODEL=off) the local reader answers', async () => {
    const r = await readMessage('Was in a meeting. tmrw evng pls', { customerNames: [] }, null);
    expect(r.route).toBe('local');
    expect(r.result).toMatchObject({ source: 'local', intents: ['reschedule'], day: { offsetDays: 1 }, slot: 'evening' });
  });

  it('5. when the LLM gives no answer, the local reader answers', async () => {
    const { llm } = spyLlm(null);
    const r = await readMessage('Was in a meeting. tmrw evng pls', { customerNames: [] }, llm);
    expect(r.route).toBe('local');
  });

  it('5. when the LLM says an address is present, the message is treated as an address from then on', async () => {
    const { llm } = spyLlm({ ...llmAnswer, addressPresent: true });
    const r = await readMessage('deliver it where my sister lives', { customerNames: [] }, llm);
    expect(r.hasAddress).toBe(true);
    expect(r.possibleAddressLeak).toBe(true);
    expect(r.result.source).toBe('local');
  });

  it('always gives the masked text for messages.body_masked', async () => {
    const r = await readMessage('call 9876543210', { customerNames: [] }, null);
    expect(String(r.masked)).toBe('call [PHONE_1]');
  });
});
