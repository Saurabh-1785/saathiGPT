// The Brands page's preview: the real first message for a made-up customer, in each language the form allows.
import { openingText } from '../../src/chat/opening.ts';
import { type Lang, LANGS } from '../../src/chat/templates.ts';

export type PreviewBrand = { name: string; tone: 'friendly' | 'formal'; languages: readonly string[]; allowed_actions: readonly string[] };

export function openingPreview(b: PreviewBrand, reason: string): { lang: Lang; text: string }[] {
  return LANGS.filter((lang) => b.languages.includes(lang)).map((lang) => ({
    lang,
    text: openingText({ reason, remark: null, lang, name: 'Kavya', brand: b.name, item: 'Earbuds', cod: 499, tone: b.tone, prepaid: b.allowed_actions.includes('prepaid') }).text,
  }));
}
