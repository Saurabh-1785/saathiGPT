// "Are you a bot?" (section 11.6): found in code, and what is left of the message without it.
import { describe, expect, it } from 'vitest';
import { withoutBotQuestion } from '../../src/read/bot-question.ts';
import { type LlmReader, readMessage } from '../../src/read/reader.ts';
import { normalize } from '../../src/read/words.ts';

const rest = (text: string) => withoutBotQuestion(normalize(text));

describe('the question', () => {
  it.each([
    'are you a bot', 'Are you a bot?', 'are you bot', 'r u a bot?', 'are u a robot', 'are you really a bot??', 'are you just a chatbot?', 'are you an AI?', 'you are a bot, right?',
    'is this a robot?', 'is this a bot', 'Is it an automated reply?', 'am i talking to a robot?', 'am I chatting with a bot', 'robot?', 'Bot?', 'robot',
    'are you a bot or a human?', 'are you a real person or a bot?', 'hello, are you a bot or what', 'ok but are you a machine?',
    'you a bot?', 'u r a bot?', 'is it a bot replying?', 'are you bot or human', 'am I speaking with a machine',
    'bot se baat ho rahi hai kya', 'aap robot to nahi ho?', 'bot ho aap?', 'tum log bot ho kya', 'kya tum asli insaan ho ya bot', 'क्या मैं रोबोट से बात कर रहा हूँ', 'நீங்கள் மனிதரா ரோபோவா?',
    'bot ho kya', 'Bot ho kya?', 'kya aap robot ho', 'kya aap bot hain?', 'aap bot ho', 'tum robot ho kya', 'tu bot hai kya', 'ye bot hai kya', 'kya yeh robot hai?', 'bhai bot ho kya yaar',
    'aap insaan ho ya robot?', 'insaan ho ya bot', 'kya main robot se baat kar raha hoon', 'bot hai kya',
    'क्या आप बॉट हो', 'क्या आप बॉट हैं?', 'आप रोबोट हो क्या?', 'बॉट हो क्या', 'क्या यह रोबोट है?', 'क्या आप इंसान हैं या रोबोट?', 'रोबोट?',
    'நீங்கள் ரோபோவா', 'நீங்கள் ரோபோவா?', 'நீங்க ஒரு ரோபோவா', 'இது ரோபோவா?', 'ரோபோவா?', 'நீங்கள் ரோபோட்டா?', 'neenga bot ah?', 'neenga robota',
  ])('%s: found, and nothing is left', (text) => expect(rest(text)).toBe(''));

  it.each([
    'my robot vacuum did not come', 'bottle toot gayi', 'is this a robot vacuum?', 'is this the robot toy I ordered?', 'mera robot kab aayega', 'kya robot kal aayega?', 'robot kal shaam ko bhej do',
    'is the robot coming tomorrow?', 'are you bringing the robot tomorrow', 'are you sending a robot?', 'yeh robot hai, mujhe nahi chahiye', 'robot hai kya parcel mein?', 'kya aap robot bhej rahe ho', 'parcel mein robot hai kya',
    'are you both coming?', 'both days are fine', 'robotics kit', 'about my order', 'Talbot Road', 'I am not a robot', 'aap bottle bhej do', 'boat ka earphone', 'are you a boAt seller?', 'are you a robot vacuum seller?',
    'robot ho to theek hai', 'aap robot wapas le jao', 'kya robot return ho sakta hai', 'mera order robot hai', 'is it a robot in the parcel?', 'ye robot hai ya vacuum', 'you sent a bot?',
    'मेरा रोबोट नहीं आया', 'रोबोट कल आएगा?', 'बोतल टूट गई', 'आप रोबोट भेज दो', 'என் ரோபோ வரவில்லை', 'ரோபோ நாளை அனுப்புங்கள்', 'பாட்டில் உடைந்தது', 'இது ரோபோ பொம்மை',
    'yes', 'kal shaam', 'I want to talk to a person', 'are you a human?', '',
  ])('%s: not the question', (text) => expect(rest(text)).toBeNull());

  it.each([
    ['are you a bot? send it tomorrow evening', 'send it tomorrow evening'],
    ['are you a bot send it tomorrow evening', 'send it tomorrow evening'],
    ['kal shaam ko bhej do. bot ho kya?', 'kal shaam ko bhej do'],
    ['kya aap robot ho, parso subah aana', 'parso subah aana'],
    ['क्या आप बॉट हो? कल शाम को भेज दो', 'कल शाम को भेज दो'],
    ['நீங்கள் ரோபோவா? நாளை மாலை அனுப்புங்கள்', 'நாளை மாலை அனுப்புங்கள்'],
    ['is this a robot? my robot vacuum did not come', 'my robot vacuum did not come'],
    ['yes. are you a bot?', 'yes'],
  ])('%s: leaves "%s"', (text, left) => expect(rest(text)).toBe(left));
});

describe('readMessage', () => {
  const never: LlmReader = async () => {
    throw new Error('the LLM must not be asked');
  };
  const read = (text: string, pendingField: string | null = null, llm: LlmReader | null = never) => readMessage(text, { customerNames: [], pendingField }, llm);

  it('needs no LLM and gives only ask_bot', async () => {
    expect(await read('are you a bot?')).toMatchObject({ route: 'code', stop: 'none', hasAddress: false, rest: '', result: { intents: ['ask_bot'], day: { type: 'none' }, slot: 'none' }, llmCall: null });
    expect((await read('hello?', null, null)).rest).toBe('hello?');
  });

  it('comes after STOP: a STOP in the same message always wins', async () => {
    for (const text of ['are you a bot? stop messaging me', 'are you a bot? STOP', 'bot ho kya? band karo', 'stop. are you a robot?']) expect([text, (await read(text)).stop]).toEqual([text, 'opt_out']);
    expect((await read('are you a bot? mat bhejo')).stop).toBe('ask');
  });

  it('is never taken for a part of the address the bot waits for', async () => {
    for (const field of ['landmark', 'line1', 'address', 'pincode']) {
      expect((await read('are you a bot?', field)).result.address).toBeUndefined();
      expect((await read('are you a bot? too slow', field)).result.address).toBeUndefined();
    }
    expect((await read('are you a bot? near SBI ATM', 'landmark')).result.address).toEqual({ landmark: 'SBI ATM' });
  });

  it('the rest is read as if it was sent alone, and only the rest reaches the LLM', async () => {
    expect((await read('are you a bot? send it tomorrow evening')).result).toMatchObject({ intents: ['ask_bot', 'reschedule'], day: { type: 'offset', offsetDays: 1 }, slot: 'evening' });
    const seen: string[] = [];
    await read('are you a bot? I was in a meeting so once the kids are back', null, async (masked) => {
      seen.push(masked);
      return { result: null, call: null };
    });
    expect(seen).toEqual(['I was in a meeting so once the kids are back']);
  });
});
