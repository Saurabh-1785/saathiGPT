// The list's filters live in the page address, so a filtered list can be shared or reloaded
// (section 10.1). This file turns the address into the API's query.
export const VIEWS = [
  { key: 'needs', label: 'Needs a person' },
  { key: 'active', label: 'Active' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'closed', label: 'Closed and opted out' },
  { key: 'all', label: 'All' },
] as const;
export type ViewKey = (typeof VIEWS)[number]['key'];

const VIEW_QUERY: Record<ViewKey, Record<string, string>> = {
  needs: { needs_human: 'true' },
  active: { state: 'opening_sent,reminded,collecting,confirming,writing,write_pending,offering_slot' },
  resolved: { state: 'resolved' },
  closed: { state: 'closed,opted_out' },
  all: {},
};

export const FILTERS = ['state', 'mode', 'reason', 'language', 'brand', 'outcome', 'source'] as const;
export type FilterKey = (typeof FILTERS)[number];

export function viewOf(params: URLSearchParams): ViewKey {
  return VIEWS.find((v) => v.key === params.get('view'))?.key ?? 'needs';
}

export function apiQuery(params: URLSearchParams): string {
  const out = new URLSearchParams(VIEW_QUERY[viewOf(params)]);
  for (const key of [...FILTERS, 'q', 'sort', 'page']) {
    const value = params.get(key);
    if (value) out.set(key, value);
  }
  return out.toString();
}

// A changed filter goes back to page 1. A state can lie outside the open view, so it opens "All".
export function withFilter(params: URLSearchParams, key: string, value: string): URLSearchParams {
  const next = new URLSearchParams(params);
  if (value) next.set(key, value);
  else next.delete(key);
  if (key !== 'page') next.delete('page');
  if (key === 'state' && value) next.set('view', 'all');
  if (key === 'view') {
    next.delete('state');
    if (value === 'needs') next.delete('view');
  }
  return next;
}
