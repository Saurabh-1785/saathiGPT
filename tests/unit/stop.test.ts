// Section 8.7: every row of the table.
import { describe, expect, it } from 'vitest';
import { checkStop } from '../../src/read/stop.ts';

describe('opt_out', () => {
  it.each(['STOP', 'stop!!', 'Stop', 'please, stop', 'stop bhai'])('%j', (m) => expect(checkStop(m)).toBe('opt_out'));

  it.each([
    'stop bhejna band karo',
    'I don’t want to receive your messages',
    'stop messaging me, I never got any parcel',
  ])('%j', (m) => expect(checkStop(m)).toBe('opt_out'));

  it.each(['aaj ke baad message mat karna', 'कल से मैसेज मत भेजो'])('%j: the day belongs to the stop request', (m) => {
    expect(checkStop(m)).toBe('opt_out');
  });
});

describe('ask', () => {
  it('message mat karo, kal subah bhej do: stop and a delivery request', () => {
    expect(checkStop('message mat karo, kal subah bhej do')).toBe('ask');
  });

  it.each(['mat bhejo', 'stop sending it'])('%j: the messages or the parcel?', (m) => expect(checkStop(m)).toBe('ask'));
});

describe('none', () => {
  it.each([
    'You people are useless idiots, stop wasting my time',
    'Pagal ho kya, baar baar message kyun',
    'I never got your message, message nahi aaya tha',
    'bus stop pe hoon, message karo',
    'don’t stop messaging me updates',
    'delivery stop karo',
  ])('%j', (m) => expect(checkStop(m)).toBe('none'));
});
