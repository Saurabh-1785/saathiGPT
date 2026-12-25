// TMS problems (section 10.6): every change that is unclear, still retried, or refused. A person looks in
// the TMS and says here what they saw. That is only written down: nothing is sent to the TMS.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Tabs } from '../components/Tabs.tsx';
import { Ago, Button, Empty, Failed, FIELD, Loading, Problem, problemText, StatusLabel } from '../components/ui.tsx';
import { opsApi, type Problem as Row, type ProblemStatus } from '../ops-api.ts';
import { linkTo, setParam } from '../router.ts';
import { answerText } from '../timeline-text.ts';
import { changeText, clockTime } from '../words.ts';

const TABS: { key: ProblemStatus | ''; label: string }[] = [
  { key: '', label: 'All' }, { key: 'needs_human', label: 'Needs checking' }, { key: 'unknown', label: 'Retrying' }, { key: 'rejected', label: 'Refused' },
];
const READBACK = { match: 'Match', no_match: 'No match', cannot_tell: 'Cannot tell' };

function Status({ w }: { w: Row }) {
  if (w.status === 'needs_human') return <StatusLabel label="Needs checking" tone="red" />;
  if (w.status === 'unknown') return <StatusLabel label="Retrying" tone="amber" {...(w.next_attempt_at ? { note: `Next try at ${clockTime(w.next_attempt_at)}` } : {})} />;
  if (w.checked) return <StatusLabel label="Not in the TMS" tone="grey" note={`Checked by ${w.checked.by}: ${w.checked.note}`} />;
  return <StatusLabel label="Refused" tone="grey" />;
}

function tries(w: Row): string {
  const last = w.last_http || w.last_error ? answerText(w.last_http ? `${w.last_http} ${w.last_error ?? ''}`.trim() : w.last_error) : 'no answer';
  return `${w.attempts} ${w.attempts === 1 ? 'try' : 'tries'}, last: ${last}`;
}

const SAYS = [{ inTms: true, label: 'It is in the TMS' }, { inTms: false, label: 'It is not in the TMS' }] as const;

function Settle({ w, onSaved }: { w: Row; onSaved: (text: string) => void }) {
  const queries = useQueryClient();
  const [says, setSays] = useState<(typeof SAYS)[number] | null>(null);
  const [note, setNote] = useState('');
  const settle = useMutation({
    mutationFn: () => opsApi.settle(w.id, says!.inTms, note.trim()),
    onSuccess: () => onSaved(`${w.awb}: saved as “${says!.label}”. New changes can be sent for this shipment again.`),
    onSettled: () => queries.invalidateQueries({ queryKey: ['problems'] }),
  });
  if (!says) {
    return <div className="flex flex-wrap gap-2">{SAYS.map((s) => <Button key={s.label} onClick={() => setSays(s)}>{s.label}</Button>)}</div>;
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (note.trim() && !settle.isPending) settle.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-2">
      <label className="block font-semibold">
        What did you see in the TMS?
        <input autoFocus required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className={`${FIELD} mt-1 font-normal`} />
      </label>
      <p className="text-[13px] text-soft">Saved on the timeline with your name. Nothing is sent to the TMS.</p>
      {settle.isError && <Problem>{problemText(settle.error)}</Problem>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" kind="main" disabled={settle.isPending || !note.trim()}>{settle.isPending ? 'Saving…' : says.label}</Button>
        <Button disabled={settle.isPending} onClick={() => setSays(null)}>Cancel</Button>
      </div>
    </form>
  );
}

function Shipment({ w }: { w: Row }) {
  return (
    <>
      {w.conversation_id ? <a {...linkTo(`/ops/conversations/${w.conversation_id}`)} className="font-semibold text-accent underline wrap-anywhere">{w.awb}</a> : <b>{w.awb}</b>}
      <span className="block text-[13px] text-soft">{w.customer}, {w.brand}</span>
    </>
  );
}

function Change({ w }: { w: Row }) {
  return <><span className="font-semibold wrap-anywhere">{changeText(w)}</span><span className="block text-[13px] text-soft">Asked for <Ago at={w.created_at} />. Key ends in <span className="font-mono">{w.id.slice(-8)}</span></span></>;
}

const TH = 'border-b border-line px-3 py-2 text-left text-[13px] font-semibold text-soft';
const TD = 'border-b border-line px-3 py-3 align-top';

export function ProblemsPage({ params }: { params: URLSearchParams }) {
  const wanted = TABS.find((t) => t.key === params.get('status'))?.key ?? '';
  const query = new URLSearchParams({ ...(wanted ? { status: wanted } : {}), page: params.get('page') ?? '1' }).toString();
  const list = useQuery({ queryKey: ['problems', query], queryFn: () => opsApi.problems(query), placeholderData: keepPreviousData });
  const [saved, setSaved] = useState('');
  const page = list.data;
  const first = page ? (page.page - 1) * page.per_page + 1 : 0;
  const read = (w: Row) => (w.readback ? READBACK[w.readback] : 'Not read back');

  return (
    <div className="pb-6">
      <h1 className="sr-only">TMS problems</h1>
      <Tabs label="Kinds of problem" open={wanted} onOpen={(key) => { setSaved(''); setParam(params, 'status', key); }} tabs={TABS.map((t) => ({ key: t.key, label: t.key && page ? `${t.label} (${page.counts[t.key]})` : t.label }))} />
      <p className="max-w-3xl px-4 py-3 text-soft">Changes the TMS did not clearly confirm. For “Needs checking”, look the shipment up in the TMS and say here what you see. Until then no other change is sent for it.</p>
      {saved && <p role="status" className="mx-3 mb-3 rounded-lg bg-accent-soft px-3 py-2 font-semibold">{saved}</p>}

      {list.isPending ? <Loading what="TMS problems" />
        : list.isError ? <Failed what="TMS problems" error={list.error} onRetry={() => void list.refetch()} />
        : page!.writes.length === 0 ? <Empty title={wanted ? 'Nothing here' : 'No TMS problems'}>{wanted ? null : 'Every change was confirmed by the TMS.'}</Empty>
        : (
          <div className={list.isPlaceholderData ? 'opacity-50' : ''}>
            <table className="hidden w-full table-fixed border-separate border-spacing-0 bg-white lg:table">
              <colgroup>{['w-[14%]', 'w-[21%]', 'w-[17%]', 'w-[14%]', 'w-[10%]', ''].map((c, i) => <col key={i} className={c} />)}</colgroup>
              <thead><tr>{['Shipment', 'Change', 'Status', 'Tries and last error', 'Read-back', 'After checking the TMS'].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr></thead>
              <tbody>
                {page!.writes.map((w) => (
                  <tr key={w.id}>
                    <td className={TD}><Shipment w={w} /></td>
                    <td className={TD}><Change w={w} /></td>
                    <td className={TD}><Status w={w} /></td>
                    <td className={TD}>{tries(w)}</td>
                    <td className={TD}>{read(w)}</td>
                    <td className={TD}>{w.status === 'needs_human' && <Settle w={w} onSaved={setSaved} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="space-y-2 px-3 lg:hidden">
              {page!.writes.map((w) => (
                <li key={w.id} className="space-y-2 rounded-xl border border-line bg-white p-3">
                  <div className="flex items-start justify-between gap-3"><div className="min-w-0"><Shipment w={w} /></div>{!w.checked && <Status w={w} />}</div>
                  {w.checked && <Status w={w} />}
                  <div><Change w={w} /></div>
                  <p className="text-soft">{tries(w)}. Read-back: {read(w).toLowerCase()}.</p>
                  {w.status === 'needs_human' && <Settle w={w} onSaved={setSaved} />}
                </li>
              ))}
            </ul>
            {page!.total > page!.per_page && (
              <div className="flex items-center gap-2 px-3 pt-3 text-soft">
                <span className="mr-auto tabular-nums">{first} to {first + page!.writes.length - 1} of {page!.total}</span>
                <Button disabled={page!.page === 1} onClick={() => setParam(params, 'page', String(page!.page - 1))}>Previous</Button>
                <Button disabled={page!.page * page!.per_page >= page!.total} onClick={() => setParam(params, 'page', String(page!.page + 1))}>Next</Button>
              </div>
            )}
          </div>
        )}
    </div>
  );
}
