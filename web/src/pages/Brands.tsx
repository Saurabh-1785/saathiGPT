// Brands (section 10.8): an admin edits, an agent reads. The preview shows the real first message for the
// form as it stands, before it is saved.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Button, Empty, Failed, FIELD, FieldProblem, FormProblem, Loading } from '../components/ui.tsx';
import { openingPreview } from '../opening-preview.ts';
import { type Brand, type BrandSettings, opsApi } from '../ops-api.ts';
import { GOAL, LANGUAGE, REASON } from '../words.ts';

const ACTIONS = ['reattempt', 'address', 'prepaid', 'rto'];
const LANGUAGES = ['en', 'hinglish', 'hi', 'ta'];
const settingsOf = ({ key: _k, name: _n, ...settings }: Brand): BrandSettings => settings;
const same = (a: BrandSettings, b: BrandSettings) =>
  a.auto_contact === b.auto_contact && a.tone === b.tone && a.remind_after_min === b.remind_after_min && a.handoff_after_min === b.handoff_after_min &&
  [...a.allowed_actions].sort().join() === [...b.allowed_actions].sort().join() && [...a.languages].sort().join() === [...b.languages].sort().join();
const minutesOk = (n: number) => Number.isInteger(n) && n >= 1 && n <= 1440;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset className="grid gap-x-3 gap-y-1 sm:grid-cols-[10rem_1fr]">
      <legend className="float-left font-semibold sm:pt-1">{label}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-1">{children}</div>
    </fieldset>
  );
}

function Form({ brand, isAdmin }: { brand: Brand; isAdmin: boolean }) {
  const queries = useQueryClient();
  const saved = settingsOf(brand);
  const [edited, setEdited] = useState<BrandSettings | null>(null);
  const [reason, setReason] = useState('CUSTOMER_NOT_REACHABLE');
  const s = edited ?? saved;
  const save = useMutation({
    mutationFn: () => opsApi.saveBrand(brand.key, s),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ['brands'] });
      setEdited(null);
    },
  });
  const set = (change: Partial<BrandSettings>) => {
    save.reset();
    setEdited({ ...s, ...change });
  };
  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
  const off = !isAdmin || save.isPending;
  const changed = !same(s, saved);
  const valid = minutesOk(s.remind_after_min) && minutesOk(s.handoff_after_min);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (changed && valid) save.mutate();
  };
  const check = (label: string, checked: boolean, onChange: () => void, disabled = off) => (
    <label key={label} className="flex min-h-9 items-center gap-2"><input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} className="size-4 accent-accent" />{label}</label>
  );
  const minutes = (label: string, key: 'remind_after_min' | 'handoff_after_min') => (
    <label className="block">
      <span className="font-semibold">{label}</span>
      <span className="mt-1 flex items-center gap-2">
        <input type="number" min={1} max={1440} required disabled={off} value={Number.isNaN(s[key]) ? '' : s[key]} onChange={(e) => set({ [key]: e.target.valueAsNumber })} className={`${FIELD} w-24! disabled:bg-paper`} />minutes
      </span>
      {minutesOk(s[key]) ? <FieldProblem error={save.error} field={key} /> : <span role="alert" className="mt-1 block border-l-4 border-ink pl-2 font-medium">A whole number from 1 to 1,440.</span>}
    </label>
  );

  return (
    <div className="grid gap-5 border-t border-line p-4 lg:grid-cols-2">
      <form onSubmit={submit} className="space-y-3">
        <Row label="First message">{check('Contact customers automatically', s.auto_contact, () => set({ auto_contact: !s.auto_contact }))}</Row>
        <Row label="Tone">
          {(['friendly', 'formal'] as const).map((t) => (
            <label key={t} className="flex min-h-9 items-center gap-2"><input type="radio" name={`tone-${brand.key}`} checked={s.tone === t} disabled={off} onChange={() => set({ tone: t })} className="size-4 accent-accent" />{t === 'friendly' ? 'Friendly' : 'Formal'}</label>
          ))}
        </Row>
        <Row label="Allowed actions">{ACTIONS.map((a) => check(GOAL[a]!, s.allowed_actions.includes(a), () => set({ allowed_actions: toggle(s.allowed_actions, a) })))}</Row>
        <Row label="Languages">{LANGUAGES.map((l) => check(l === 'en' ? 'English, always on' : LANGUAGE[l]!, s.languages.includes(l), () => set({ languages: toggle(s.languages, l) }), off || l === 'en'))}</Row>
        <div className="flex flex-wrap gap-x-6 gap-y-3">{minutes('Reminder after', 'remind_after_min')}{minutes('Pass to a person after', 'handoff_after_min')}</div>
        <p className="text-soft">Refunds and discounts cannot be switched on.</p>
        <FormProblem error={save.error} fields={['remind_after_min', 'handoff_after_min']} />
        {isAdmin && (
          <div className="flex items-center gap-3">
            <Button type="submit" kind="main" disabled={!changed || !valid || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
            {changed && <Button disabled={save.isPending} onClick={() => setEdited(null)}>Undo</Button>}
            {save.isSuccess && !changed && <span role="status" className="font-semibold">Saved. New chats use it.</span>}
          </div>
        )}
      </form>
      <section aria-label="Preview">
        <label className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold">First message when</span>
          <select value={reason} onChange={(e) => setReason(e.target.value)} className={`${FIELD} w-auto!`}>{Object.entries(REASON).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>
        </label>
        <dl className="mt-3 space-y-2">
          {openingPreview({ ...s, name: brand.name }, reason).map((p) => (
            <div key={p.lang} className="rounded-xl bg-accent-soft px-3 py-2">
              <dt className="text-[13px] font-semibold text-soft">{LANGUAGE[p.lang]}</dt>
              <dd lang={p.lang === 'hinglish' ? 'en' : p.lang} className="msg">{p.text}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-[13px] text-soft">For a made-up customer with a ₹499 order.</p>
      </section>
    </div>
  );
}

export function BrandsPage({ isAdmin }: { isAdmin: boolean }) {
  const brands = useQuery({ queryKey: ['brands'], queryFn: opsApi.brands });
  const [open, setOpen] = useState<string | null>(null);
  const list = [...(brands.data?.brands ?? [])].sort((a, b) => Number(b.auto_contact) - Number(a.auto_contact));
  return (
    <div className="space-y-3 p-3 pb-6 lg:p-4">
      <h1 className="text-lg font-semibold">Brands</h1>
      <p className="text-soft">{isAdmin ? 'A change is used from the next message on.' : 'You can read the settings. Only an admin can change them.'}</p>
      {brands.isPending ? <Loading what="brands" /> : brands.isError ? <Failed what="brands" error={brands.error} onRetry={() => void brands.refetch()} />
        : list.length === 0 ? <Empty title="No brands yet">They appear with the first failed delivery.</Empty>
        : (
          <ul className="space-y-2">
            {list.map((b) => (
              <li key={b.key} className="rounded-xl border border-line bg-white">
                <button type="button" aria-expanded={open === b.key} onClick={() => setOpen(open === b.key ? null : b.key)} className="flex min-h-12 w-full flex-wrap items-center gap-x-4 gap-y-0.5 px-4 py-2 text-left">
                  <span className="text-base font-semibold">{b.name}</span>
                  <span className="text-soft">{b.auto_contact ? 'Contacted automatically' : 'Not contacted automatically'}, {b.tone}, reminder after {b.remind_after_min} min</span>
                  <span className="ml-auto font-semibold text-accent">{open === b.key ? 'Close' : isAdmin ? 'Edit' : 'View'}</span>
                </button>
                {open === b.key && <Form brand={b} isAdmin={isAdmin} />}
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}
