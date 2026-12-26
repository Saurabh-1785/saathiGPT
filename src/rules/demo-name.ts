// The customer name a visitor types on /demo. The page and the server use the same rule and words.
const MAX_LENGTH = 60;
const MAX_DIGITS = 5;
const ALLOWED = /^[\p{L}\p{M}\p{Nd} .'-]+$/u;

// What is wrong with the name, or null. Six digits could be a pincode, and ten a phone number.
export function demoNameProblem(name: string): string | null {
  const text = name.trim();
  if (text.length < 1 || text.length > MAX_LENGTH) return `Write a name of 1 to ${MAX_LENGTH} characters.`;
  if (!ALLOWED.test(text)) return "Use only letters, digits, spaces, full stops, hyphens and '.";
  if ((text.match(/\p{Nd}/gu) ?? []).length > MAX_DIGITS) return `Use at most ${MAX_DIGITS} digits, and no phone number or pincode.`;
  return null;
}
