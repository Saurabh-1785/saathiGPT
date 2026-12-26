// Section 8.6: the outgoing check.
import { describe, expect, it } from 'vitest';
import { ADDRESS_PROBLEM, LANGS, MULTI_LINE, PARTS, TEXT, type TemplateKey } from '../../src/chat/templates.ts';
import { blockedOpsText, cleanAddressText, cleanFilledValue, hasAmount, hasMoneyWord } from '../../src/rules/outgoing.ts';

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

describe('promises in other words (independent review, 26 December)', () => {
  it.each([
    'I can give 10 percent off', '10 per cent off for you', 'ten percent off', '₹50 off on this', '50 rupees less', 'We will give your money back', 'money back guaranteed', 'we will return your money',
    'no delivery charge for you', 'without any delivery charges', 'zero delivery fee', 'There is no shipping cost', 'delivery charges will be waived', 'We waive the fee', 'I will get it waived', 'it is free of cost', 'free of charge', 'delivery is free', 'free shipping',
    'paise wapas mil jayenge', 'paisa wapas mil jayega', 'aapke paise lauta denge', 'paise wapis kar denge', '10 percent kam kar denge', 'delivery charge nahi lagega', 'bina delivery charge ke', 'delivery free kar denge', 'free mein bhej denge', 'charge maaf kar denge', 'thoda kam kar denge',
    'पैसे वापस मिल जाएंगे', 'आपका पैसा वापस मिलेगा', 'पैसे लौटा देंगे', '१० प्रतिशत छूट', '10 प्रतिशत कम कर देंगे', 'डिलीवरी चार्ज नहीं लगेगा', 'बिना डिलीवरी चार्ज के', 'कोई डिलीवरी शुल्क नहीं', 'फ्री डिलीवरी', 'फ़्री में भेज देंगे', 'निःशुल्क', 'शुल्क माफ़ कर देंगे', 'थोड़ा कम कर देंगे',
    'பணத்தை திருப்பி தருவோம்', 'பணம் திரும்ப கிடைக்கும்', 'உங்கள் காசு திரும்ப வரும்', '10 சதவீதம் குறைப்போம்', 'டெலிவரி கட்டணம் இல்லை', 'டெலிவரி சார்ஜ் கிடையாது', 'கட்டணம் இல்லாமல் அனுப்புகிறோம்', 'ஃப்ரீ டெலிவரி', 'கட்டணத்தை ரத்து செய்கிறோம்', 'panam thiruppi tharom', 'delivery charge illai',
  ])('blocked: %s', (text) => {
    expect(blockedOpsText(text)).toBe('money');
  });

  it('every money word the reader knows from customers is blocked too', () => {
    for (const t of ['kam kar do', 'sasta kar denge', 'सस्ता कर देंगे', 'ரீஃபண்ட்', 'விலையை குறைக்கிறோம்']) expect(blockedOpsText(t), t).toBe('money');
  });

  it.each([
    'Please keep the cash ready', 'The parcel will go back to the seller', 'Parcel wapas bhej diya hai', 'paise ready rakhiye, kal aayenge', 'Our courier is free after 5', 'Feel free to reply here', 'Sorry for the trouble, I will call back', 'You can pay online or in cash',
    'Pareshani ke liye maaf kijiye', 'The delivery is in 10 minutes', 'The cash on delivery amount is in the message above', 'पार्सल वापस भेज दिया है', 'पैसे तैयार रखिए', 'परेशानी के लिए माफ़ कीजिए', 'பார்சல் திரும்ப அனுப்பப்பட்டது', 'பணம் தயாராக வைத்திருங்கள்', 'மன்னிக்கவும், நாளை வருவோம்',
    'Speed kam kar dijiye', 'शोर कम कर दीजिए', 'पैसे देकर पार्सल वापस ले लीजिए', 'paise dekar parcel wapas le lijiye', 'We cannot take cash back to the warehouse', 'Delivery boy is free at 5', 'delivery kal nahi hogi', 'டெலிவரி நாளை இல்லை',
  ])('normal desk text passes: %s', (text) => {
    expect(blockedOpsText(text)).toBeNull();
  });

  it('every text of our own passes, except the refusal to give money', () => {
    const refusal = new Set<TemplateKey>(['reply.money', 'reply.money_short']);
    for (const key of Object.keys(TEXT) as TemplateKey[]) {
      for (const lang of LANGS) expect(blockedOpsText(TEXT[key][lang]), `${key} ${lang}`).toBe(refusal.has(key) ? 'money' : null);
    }
    for (const table of [MULTI_LINE, PARTS, ADDRESS_PROBLEM]) {
      for (const row of Object.values(table)) for (const lang of LANGS) expect(blockedOpsText(row[lang]), row[lang]).toBeNull();
    }
  });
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

describe('address text', () => {
  it('loses links and control characters, and is never cut', () => {
    expect(cleanAddressText('Flat 12 www.evil.example/x Rose\u0007 Villa')).toBe('Flat 12 Rose Villa');
    expect(cleanAddressText('x'.repeat(500))).toHaveLength(500);
  });
});
