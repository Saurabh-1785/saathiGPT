// Can this message hold a phone number that no pattern finds, such as "9.8.1.2..." or "nine eight one two..."?
// Then the whole message stays with our own reader and never goes to the LLM, not even as an earlier message.
import { asciiDigits } from './digits.ts';
import { normalize } from './words.ts';

const MANY_DIGITS = 10;
const MANY_WORDS = 6;

const NUMBER_WORDS = new Set([
  'zero oh one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen',
  'twenty thirty forty fourty fifty sixty seventy eighty ninety hundred double triple',
  'shunya sunya ek do teen tin char chaar panch paanch pach paach che chhe chhah chah cheh chhai saat sat aath ath aat nau nao das dus',
  'शून्य ज़ीरो जीरो एक दो तीन चार पाँच पांच पाच छह छः छ छै छे सात आठ नौ दस',
  'वन टू थ्री फोर फ़ोर फाइव फ़ाइव सिक्स सेवन एट नाइन टेन डबल ट्रिपल',
  'பூஜ்யம் பூஜ்ஜியம் சைபர் ஜீரோ சீரோ ஒன்று ஒண்ணு ஒன்னு இரண்டு ரெண்டு மூன்று மூணு மூனு நான்கு நாலு ஐந்து அஞ்சு ஆறு ஏழு எட்டு ஒன்பது ஒம்பது பத்து',
  'ஒன் டூ த்ரீ ஃபோர் போர் ஃபைவ் பைவ் சிக்ஸ் செவன் எய்ட் நைன் டபுள்',
  'poojyam onnu onru ondru rendu irandu moonu munu moonru moondru naalu nalu naangu nangu anju ainthu aindhu aaru aru ezhu elu yezhu ettu ombathu ombadhu onbathu onbadhu pathu paththu',
].flatMap((line) => line.normalize('NFC').split(' ')));

export function mayHoldPhone(text: string): boolean {
  const plain = asciiDigits(normalize(text)).toLowerCase();
  if ((plain.match(/\d/g)?.length ?? 0) >= MANY_DIGITS) return true;

  // Number words in a row, whatever signs stand between them. Digits may stand between them too, but digits
  // alone are only counted above.
  let row = 0;
  let words = 0;
  for (const [part] of plain.matchAll(/[\p{L}\p{M}]+|\d+/gu)) {
    const word = NUMBER_WORDS.has(part);
    if (!word && !/\d/.test(part)) {
      row = 0;
      words = 0;
      continue;
    }
    row++;
    if (word) words++;
    if (row >= MANY_WORDS && words > 0) return true;
  }
  return false;
}
