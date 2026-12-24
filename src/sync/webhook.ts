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
