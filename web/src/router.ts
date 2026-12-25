// The console's addresses: /ops and /ops/conversations/{id}. A few lines instead of a router package.
import { type MouseEvent, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const tell = () => listeners.forEach((fn) => fn());
// The list as it was last open, with its filters, for "Back" in a chat.
let lastList = '/ops';

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  window.addEventListener('popstate', fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('popstate', fn);
  };
}

export function navigate(to: string, replace = false): void {
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  tell();
}

export function useAddress(): { path: string; params: URLSearchParams } {
  const address = useSyncExternalStore(subscribe, () => location.pathname + location.search);
  const [path = '', search = ''] = address.split('?');
  if (path === '/ops') lastList = address;
  return { path, params: new URLSearchParams(search) };
}

export const listAddress = () => lastList;

// For a real <a href>: a plain click stays on the page; a new tab or window still works.
export const linkTo = (to: string) => ({
  href: to,
  onClick: (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  },
});
