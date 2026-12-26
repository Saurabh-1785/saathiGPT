// Status (section 10.9). The numbers come from the server's memory. Like every page it reloads when the
// version changes; calls and pauses pass without a change, so there is also a Refresh button.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Ago, Button, Failed, FIELD, Loading, Problem, problemText } from '../components/ui.tsx';
import { rupeesText } from '../metrics-text.ts';
import { opsApi, type Policy, type Status } from '../ops-api.ts';
import { clockTime, fullTime } from '../words.ts';

function Card({ title, rows, children }: { title: string; rows?: [string, ReactNode][]; children?: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-white p-4">
      <h2 className="mb-2 text-base font-semibold">{title}</h2>
      {rows && (
        <dl className="grid grid-cols-[11rem_1fr] gap-x-3 gap-y-1.5">
          {rows.map(([name, value]) => <div key={name} className="contents"><dt className="text-soft">{name}</dt><dd className="wrap-anywhere">{value}</dd></div>)}
        </dl>
      )}
      {children}
    </section>
  );
}

const LLM_OFF = { credit: 'Out of credit', cap: 'Today’s budget is used up', paused: 'Paused after failures, for a minute' };
const model = (m: string) => (m === 'off' ? 'None. Our own reader reads every message.' : m === 'fake' ? 'A fake one, for tests' : m);

const RULES: { key: keyof Policy; label: string }[] = [
  { key: 'second_reattempt', label: 'A new day after a booking' },
  { key: 'rto_after_reattempt', label: 'A return after a booking' },
  { key: 'reattempt_after_rto', label: 'A booking after a return' },
  { key: 'second_address', label: 'A second new address' },
];

function PolicyForm({ saved, isAdmin }: { saved: Policy; isAdmin: boolean }) {
  const queries = useQueryClient();
  const [edited, setEdited] = useState<Policy | null>(null);
  const save = useMutation({
    mutationFn: (p: Policy) => opsApi.savePolicy(p),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ['status'] });
      setEdited(null);
    },
  });
  const policy = edited ?? saved;
  const changed = RULES.some((r) => policy[r.key] !== saved[r.key]);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (changed) save.mutate(policy); }} className="space-y-2.5">
      <p className="text-soft">When a customer changes their mind after the TMS confirmed something, the bot does it alone or a person decides.</p>
      {RULES.map((r) => (
        <label key={r.key} className="grid items-center gap-x-3 gap-y-1 sm:grid-cols-[13rem_1fr]">
          <span className="font-semibold">{r.label}</span>
          <select disabled={!isAdmin || save.isPending} value={policy[r.key]} onChange={(e) => { save.reset(); setEdited({ ...policy, [r.key]: e.target.value } as Policy); }} className={`${FIELD} disabled:bg-paper sm:max-w-64`}>
            <option value="auto">The bot does it</option>
            {r.key === 'reattempt_after_rto' && <option value="recent">The bot, within 30 minutes</option>}
            <option value="human">A person decides</option>
          </select>
        </label>
      ))}
      {save.isError && <Problem>{problemText(save.error)}</Problem>}
      {isAdmin ? (
        <div className="flex items-center gap-3">
          <Button type="submit" kind="main" disabled={!changed || save.isPending}>{save.isPending ? 'Saving…' : 'Save rules'}</Button>
          {save.isSuccess && !changed && <span role="status" className="font-semibold">Saved</span>}
        </div>
      ) : <p className="text-soft">Only an admin can change these.</p>}
    </form>
  );
}

function Cards({ s, isAdmin }: { s: Status; isAdmin: boolean }) {
  const { sync, tms, llm, demo } = s;
  const never = 'None since the app started';
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Card title="Sync with the TMS" rows={[
        ['Regular check', sync.on ? 'On' : 'Off'],
        ['Last successful check', sync.last_success_at ? <Ago at={sync.last_success_at} /> : never],
        ['Last webhook', sync.last_webhook_at ? <Ago at={sync.last_webhook_at} /> : never],
        ['Failed deliveries saved', String(sync.ndrs_imported)],
        ['First import', sync.import_done ? 'Finished, 0 pages left' : sync.pages_left === null ? 'Not started yet' : `${sync.pages_left} ${sync.pages_left === 1 ? 'page' : 'pages'} left`],
      ]} />
      <Card title="TMS calls" rows={[
        ['Our own key', `${tms.calls} of ${tms.max} in the last ${tms.window_s} seconds`],
        ['Pause after a 429', tms.paused_until ? `Until ${clockTime(tms.paused_until)}` : 'None'],
      ]} />
      <Card title="Reading messages" rows={[
        ['LLM in use', model(llm.model)],
        ...(llm.model === 'off' ? [] : [['Working', llm.off ? `${LLM_OFF[llm.off]}. Our own reader takes over.` : 'Yes'] as [string, ReactNode]]),
        ['Failures in the last hour', String(llm.failures_last_hour)],
        ['Cost today', `${rupeesText(llm.cost_today_inr)} of ${rupeesText(llm.cap_inr)}`],
        ['Possible address leaks', String(s.possible_address_leaks)],
      ]}>
        <p className="mt-2 text-[13px] text-soft">A leak is a message where our detector missed an address and the LLM saw it. It is never sent to the LLM again.</p>
      </Card>
      <Card title="Demo page" rows={[
        ['Page', demo.on ? 'On' : 'Off'],
        ['Failed tries today', String(demo.failures_today)],
        ['Last failure', demo.last_failure_at ? <><Ago at={demo.last_failure_at} />, {demo.last_failure}</> : never],
        ['New parcels', demo.backup_until ? `The TMS cannot make them. Saved parcels are used until ${clockTime(demo.backup_until)}` : 'Made by the TMS'],
        ['Saved parcels used today', `${s.demo_backups_today} of ${demo.backup_max}`],
      ]} />
      <Card title="App" rows={[['Version', s.version], ['Started', <><Ago at={s.started_at} />, {fullTime(s.started_at)}</>]]} />
      <div className="lg:col-span-2"><Card title="Changes after a confirmed result"><PolicyForm saved={s.tms_change_policy} isAdmin={isAdmin} /></Card></div>
    </div>
  );
}

export function StatusPage({ isAdmin }: { isAdmin: boolean }) {
  const status = useQuery({ queryKey: ['status'], queryFn: opsApi.status });
  return (
    <div className="space-y-3 p-3 pb-6 lg:p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-lg font-semibold">Status</h1>
        {status.data && <span className="text-soft">Read <Ago at={new Date(status.dataUpdatedAt).toISOString()} /></span>}
        <Button disabled={status.isFetching} onClick={() => void status.refetch()}>Refresh</Button>
      </div>
      {status.isPending ? <Loading what="the status" /> : status.isError ? <Failed what="the status" error={status.error} onRetry={() => void status.refetch()} /> : <Cards s={status.data} isAdmin={isAdmin} />}
    </div>
  );
}
