// Turns a webhook hint into an ingest (section 9.3). The webhook is undocumented and unsigned, so
// nothing in it is trusted: at most an AWB is taken from it, and the record is then fetched from
// the TMS. The paths are guesses until the sandbox check 12.

const AWB = /^[A-Za-z0-9][A-Za-z0-9-]{3,39}$/;

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

// The AWB in `awb`, `data.awb` or `ndr.awb`, or null when there is none that looks like one.
export function awbFromHint(body: unknown): string | null {
  for (const candidate of [field(body, 'awb'), field(field(body, 'data'), 'awb'), field(field(body, 'ndr'), 'awb')]) {
    if (typeof candidate === 'string' && AWB.test(candidate)) return candidate;
  }
  return null;
}

// The field names of a payload, as paths ("data.awb"), three levels deep. Values are left out, so
// the log can show what the TMS sends without any customer detail.
export function fieldNames(body: unknown, prefix = '', depth = 0): string[] {
  if (body === null || typeof body !== 'object' || Array.isArray(body) || depth > 2) return [];
  const names: string[] = [];
  for (const [key, value] of Object.entries(body)) {
    const path = prefix ? `${prefix}.${key}` : key;
    names.push(path, ...fieldNames(value, path, depth + 1));
  }
  return depth === 0 ? names.sort().slice(0, 50) : names;
}
