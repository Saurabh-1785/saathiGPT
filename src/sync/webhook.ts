// Turns a webhook hint into an ingest (section 9.3). The webhook is undocumented and unsigned, so
// nothing in it is trusted: at most an AWB is taken from it, and the record is then fetched from
// the TMS. The paths are guesses until the sandbox check 12.

const AWB = /^[A-Za-z0-9][A-Za-z0-9-]{3,39}$/;

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

const AWB_PATHS = ['awb', 'data.awb', 'ndr.awb'];

function at(body: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => field(value, key), body);
}

// Which of the paths we look in holds the AWB, or null.
export function awbPathInHint(body: unknown): string | null {
  return AWB_PATHS.find((p) => {
    const v = at(body, p);
    return typeof v === 'string' && AWB.test(v);
  }) ?? null;
}

// The AWB in `awb`, `data.awb` or `ndr.awb`, or null when there is none that looks like one.
export function awbFromHint(body: unknown): string | null {
  const path = awbPathInHint(body);
  return path ? (at(body, path) as string) : null;
}

// Fields anywhere in the payload whose value looks like a Dellivery AWB: where the TMS really puts it.
export function awbLikeFields(body: unknown): string[] {
  return fieldNames(body).filter((p) => {
    const v = at(body, p);
    return typeof v === 'string' && /^DLV[A-Z0-9]{6,20}$/i.test(v);
  });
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
