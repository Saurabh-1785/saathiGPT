// Search and the seven filters of section 10.3. Every change goes into the page address.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type FilterKey, FILTERS, withFilter } from '../list-query.ts';
import { opsApi } from '../ops-api.ts';
import { navigate } from '../router.ts';
import { LANGUAGE, OUTCOME, REASON, SOURCE, STATE } from '../words.ts';
import { Button, FIELD } from './ui.tsx';

const pairs = (words: Record<string, string>) => Object.entries(words);
const OPTIONS: Record<Exclude<FilterKey, 'brand'>, { label: string; options: [string, string][] }> = {
  state: { label: 'State', options: Object.entries(STATE).map(([key, s]) => [key, s.label]) },
  mode: { label: 'Handled by', options: [['agent', 'Bot'], ['human', 'A person'], ['me', 'Me']] },
  reason: { label: 'Reason', options: pairs(REASON) },
  language: { label: 'Language', options: pairs(LANGUAGE) },
  outcome: { label: 'Outcome', options: pairs(OUTCOME) },
  source: { label: 'Source', options: pairs(SOURCE) },
};

export const setAddress = (params: URLSearchParams, replace = false) => {
  const query = params.toString();
  navigate(query ? `/ops?${query}` : '/ops', replace);
};

function Search({ params }: { params: URLSearchParams }) {
  const inAddress = params.get('q') ?? '';
  const [text, setText] = useState(inAddress);
  useEffect(() => setText(inAddress), [inAddress]);
  // Searches a moment after the last key, without a new entry in the browser's history.
  useEffect(() => {
    const wanted = text.trim();
    if (wanted === inAddress) return;
    const timer = setTimeout(() => setAddress(withFilter(new URLSearchParams(location.search), 'q', wanted), true), 350);
    return () => clearTimeout(timer);
  }, [text, inAddress]);
  return <input type="search" aria-label="Search by AWB" placeholder="Search by AWB" maxLength={40} value={text} onChange={(e) => setText(e.target.value)} className={`${FIELD} lg:w-44`} />;
}

export function Filters({ params }: { params: URLSearchParams }) {
  const [open, setOpen] = useState(false);
  const brands = useQuery({ queryKey: ['brands'], queryFn: opsApi.brands });
  const used = FILTERS.filter((key) => params.get(key)).length;
  const clear = () => {
    const next = new URLSearchParams(params);
    for (const key of [...FILTERS, 'q', 'page']) next.delete(key);
    setAddress(next);
  };

  return (
    <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
      <div className="flex w-full gap-2 lg:w-auto">
        <Search params={params} />
        <Button aria-expanded={open} aria-controls="filters" onClick={() => setOpen(!open)} className="shrink-0 lg:hidden">
          Filters{used ? ` (${used})` : ''}
        </Button>
      </div>
      <div id="filters" className={`${open ? 'grid' : 'hidden'} w-full grid-cols-2 gap-2 lg:grid lg:min-w-0 lg:flex-1 lg:grid-cols-7`}>
        {FILTERS.map((key) => {
          const f = key === 'brand' ? { label: 'Brand', options: (brands.data?.brands ?? []).map((b): [string, string] => [b.key, b.name]) } : OPTIONS[key];
          const value = params.get(key) ?? '';
          return (
            <select key={key} aria-label={f.label} value={value} onChange={(e) => setAddress(withFilter(params, key, e.target.value))} className={`${FIELD} text-ellipsis lg:px-1.5 ${value ? 'border-accent! bg-accent-soft! font-semibold text-accent!' : ''}`}>
              <option value="">{f.label}</option>
              {f.options.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
          );
        })}
      </div>
      {(used > 0 || params.get('q')) && <button type="button" onClick={clear} className="min-h-9 shrink-0 px-1 font-semibold text-accent underline">Clear filters</button>}
    </div>
  );
}
