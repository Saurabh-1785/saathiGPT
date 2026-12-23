// Section 8.6: the outgoing check.
import { describe, expect, it } from 'vitest';
import { blockedOpsText, cleanFilledValue, hasAmount, hasMoneyWord } from '../../src/rules/outgoing.ts';

describe('text typed by an ops user', () => {
  it.each([
    'We will refund you', 'You get a discount', 'Cashback on next order', 'Use this coupon', 'Get 10% off', 'get 10 % OFF',
    'Free delivery for you', 'We will pay compensation', 'Thoda chhoot de denge', 'Paise wapas mil jayenge',
    'आपको छूट मिलेगी', 'रिफंड हो जाएगा', 'मुफ़्त डिलीवरी', 'मुफ्त डिलीवरी', 'உங்களுக்கு தள்ளுபடி', 'இலவச டெலிவரி',
  ])('blocks a money promise: %s', (text) => {
    expect(blockedOpsText(text)).toBe('money');
  });

  it.each(['Please share the OTP', 'Tell me your PIN', 'What is the CVV?', 'Send your card number', 'UPI PIN bata do', 'card no please'])(
    'blocks asking for a secret: %s',
    (text) => {
      expect(blockedOpsText(text)).toBe('secret');
    },
  );

  it.each(['Your parcel will come tomorrow morning', 'Please share the pin code', 'Pincode bata dijiye', 'Thank you for waiting'])(
    'lets normal text through: %s',
    (text) => {
      expect(blockedOpsText(text)).toBeNull();
    },
  );
});

describe('money words and amounts in templates', () => {
  it('finds money words and amounts', () => {
    expect(hasMoneyWord('No refund is possible')).toBe(true);
    expect(hasMoneyWord('Delivery tomorrow')).toBe(false);
    expect(hasAmount('Pay ₹499 online')).toBe(true);
    expect(hasAmount('Rs. 499')).toBe(true);
    expect(hasAmount('{cod}')).toBe(false);
    expect(hasAmount('Delivery: {day}, {slot}')).toBe(false);
  });
});

describe('filled values', () => {
  it('cuts item, brand and address text to 120 characters', () => {
    expect(cleanFilledValue('x'.repeat(200))).toHaveLength(120);
  });

  it('removes links and control characters', () => {
    expect(cleanFilledValue('Kurta https://evil.example/x?y=1 blue')).toBe('Kurta blue');
    expect(cleanFilledValue('Kurta www.evil.example blue')).toBe('Kurta blue');
    expect(cleanFilledValue('Kurta\u0000\u0007\u202E blue\nline')).toBe('Kurta blue line');
  });
});
