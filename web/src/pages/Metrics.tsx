// Metrics (section 10.7). The two notes on top are always there, also while loading: a booking is not a
// delivery, and these customers are simulated. A number over nothing says "No data yet".
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { fieldError } from '../api.ts';
import { Failed, FIELD, FieldProblem, Loading } from '../components/ui.tsx';
import { NO_DATA, rateText, rupeesText, spanText } from '../metrics-text.ts';
import { type Metrics, opsApi } from '../ops-api.ts';
import { setParam } from '../router.ts';
import { dayText, fullTime, OUTCOME, SOURCE } from '../words.ts';

function Filters({ params, from, to, error }: { params: URLSearchParams; from: string; to: string; error: unknown }) {
  const brands = useQuery({ queryKey: ['brands'], queryFn: opsApi.brands });
  const field = `${FIELD} mt-1 font-normal`;
  const pick = (key: string, label: string, options: [string, string][]) => (
    <label className="block text-[13px] font-semibold">
      {label}
      <select value={params.get(key) ?? ''} onChange={(e) => setParam(params, key, e.target.value)} className={field}>
        <option value="">All</option>
        {options.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </select>
    </label>
  );
  const day = (key: 'from' | 'to', label: string, value: string, limit: { min?: string; max?: string }) => (
    <label className="block text-[13px] font-semibold">
      {label}
      <input type="date" value={value} {...limit} onChange={(e) => e.target.value && setParam(params, key, e.target.value)} className={field} />
      <FieldProblem error={error} field={key} />
    </label>
  );
  return (
    <div className="grid grid-cols-2 gap-2 lg:w-[44rem] lg:grid-cols-4">
      {day('from', 'First message from', from, { max: to })}
      {day('to', 'Until', to, { min: from })}
      {pick('brand', 'Brand', (brands.data?.brands ?? []).map((b): [string, string] => [b.key, b.name]))}
      {pick('source', 'Source', Object.entries(SOURCE))}
    </div>
  );
}

function Tile({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-white p-4">
      <dt className="font-semibold">{label}</dt>
      <dd>
        <span className={`mt-1 block tabular-nums ${value === NO_DATA ? 'text-lg text-soft' : 'text-2xl font-semibold'}`}>{value}</span>
        <span className="mt-1 block text-[13px] text-soft">{children}</span>
      </dd>
    </div>
  );
}

// Counts of one thing split into kinds. One colour, because the name stands beside each bar.
function Bars({ title, note, rows }: { title: string; note: string; rows: [string, number][] }) {
  const most = Math.max(...rows.map(([, n]) => n));
  return (
    <section className="rounded-xl border border-line bg-white p-4">
      <h2 className="font-semibold">{title}</h2>
      {most === 0 ? <p className="mt-1 text-lg text-soft">{NO_DATA}</p> : (
        <table className="mt-2 w-full">
          <tbody>
            {rows.map(([name, n]) => (
              <tr key={name}>
                <th scope="row" className="w-44 py-1 pr-3 text-left font-normal">{name}</th>
                <td className="py-1"><svg aria-hidden="true" className="block h-2.5 w-full"><rect width={`${(100 * n) / most}%`} height="100%" rx="3" className="fill-accent" /></svg></td>
                <td className="w-12 py-1 pl-3 text-right font-semibold tabular-nums">{n}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-2 text-[13px] text-soft">{note}</p>
    </section>
  );
}

function Numbers({ m }: { m: Metrics }) {
  const of = (n: number) => (m.contacted ? `${n} of ${m.contacted} contacted` : 'Nobody was contacted in this period');
  return (
    <div className="space-y-3">
      <section className="rounded-xl border border-line bg-white p-5">
        <h2 className="text-base font-semibold">Rescued</h2>
        <p className={m.rescued_pct === null ? 'mt-1 text-4xl font-semibold text-soft' : 'mt-1 text-6xl font-semibold tracking-tight'}>{rateText(m.rescued_pct)}</p>
        <p className="mt-1 text-soft">{m.contacted ? `A new delivery is booked for ${of(m.rescued)}.` : `${of(0)}.`}</p>
        <p className="mt-4 text-base font-semibold">Rescued or fixed: <span className="text-xl tabular-nums">{rateText(m.rescued_or_fixed_pct)}</span></p>
        <p className="text-soft">{m.contacted ? `Adds customers who corrected the address or switched to prepaid but gave no slot: ${of(m.rescued_or_fixed)}.` : 'Adds customers who corrected the address or switched to prepaid but gave no slot.'}</p>
      </section>

      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Contacted" value={m.contacted ? String(m.contacted) : NO_DATA}>Failed deliveries with a first message sent. The base for every rate.</Tile>
        <Tile label="Replied" value={rateText(m.replied_pct)}>{of(m.replied)}. By phone the desk reaches about 35%.</Tile>
        <Tile label="Resolved" value={rateText(m.resolved_pct)}>{of(m.resolved)}. Work the desk no longer has to do.</Tile>
        <Tile label="Median time to resolve" value={spanText(m.median_minutes_to_resolve)}>From the first message, resolved ones only. Target: under 2 hours.</Tile>
        <Tile label="First message within 30 minutes" value={rateText(m.within_30.pct)}>
          {m.within_30.ndrs ? `${m.within_30.in_time} of ${m.within_30.ndrs} deliveries that failed after go-live.` : `Counts deliveries that failed after go-live, ${fullTime(m.go_live_at)}.`}
        </Tile>
        <Tile label="Needs a person now" value={rateText(m.needs_human_pct)}>{of(m.needs_human)}. Handed off and not solved yet. The number at the top also counts other chats a person holds.</Tile>
        <Tile label="Opted out" value={rateText(m.opted_out_pct)}>{of(m.opted_out)}. Rises when messages annoy people.</Tile>
        <Tile label="LLM cost per rescued" value={rupeesText(m.cost_inr.per_rescued_llm)}>What we really spent: {rupeesText(m.cost_inr.llm_total)} in all.</Tile>
      </dl>

      <div className="grid gap-3 lg:grid-cols-3">
        <Bars title="What was agreed" note="One outcome per failed delivery, saved only when the TMS confirmed it. A booking that was cancelled later counts as RTO." rows={(['reattempt', 'address_updated', 'prepaid', 'rto'] as const).map((k) => [OUTCOME[k]!, m.by_outcome[k]])} />
        <Bars title="How the TMS confirmed" note="Everything below the first line is a change whose first answer got lost." rows={[['First answer', m.write_health.response], ['Retry, same key', m.write_health.retry], ['Read back', m.write_health.readback], ['A person checked', m.write_health.human]]} />
        <section className="rounded-xl border border-line bg-white p-4">
          <h2 className="font-semibold">Estimated live cost per rescued</h2>
          <p className={`mt-1 tabular-nums ${m.cost_inr.per_rescued_estimated_live === null ? 'text-lg text-soft' : 'text-2xl font-semibold'}`}>{rupeesText(m.cost_inr.per_rescued_estimated_live)}</p>
          <p className="mt-1 text-[13px] text-soft">
            The LLM cost plus {m.messages_sent} messages sent at ₹{m.message_price_inr} each, the WhatsApp price with GST. Leaves out the desk’s time. The limit is ₹10; a return costs the brand ₹150 to ₹200.
          </p>
        </section>
      </div>
    </div>
  );
}

export function MetricsPage({ params }: { params: URLSearchParams }) {
  const query = new URLSearchParams(['from', 'to', 'brand', 'source'].flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : []))).toString();
  const metrics = useQuery({ queryKey: ['metrics', query], queryFn: () => opsApi.metrics(query), placeholderData: keepPreviousData });
  const m = metrics.data;
  return (
    <div className="space-y-3 p-3 pb-6 lg:p-4">
      <h1 className="sr-only">Metrics</h1>
      <div className="rounded-xl border-l-4 border-accent bg-accent-soft px-4 py-2.5">
        <p className="font-semibold">A booked re-attempt is not a delivery. The sandbox does not tell us if the parcel arrived.</p>
        <p className="font-semibold">These customers are simulated.</p>
      </div>
      <Filters params={params} from={params.get('from') ?? m?.from ?? ''} to={params.get('to') ?? m?.to ?? ''} error={metrics.error} />
      {metrics.isPending ? <Loading what="metrics" />
        : fieldError(metrics.error, 'from') || fieldError(metrics.error, 'to') ? <p className="text-soft">Choose other days to see the numbers.</p>
        : metrics.isError ? <Failed what="metrics" error={metrics.error} onRetry={() => void metrics.refetch()} />
        : <div className={metrics.isPlaceholderData ? 'opacity-50' : ''}>
            <p className="mb-2 text-soft">First messages from {dayText(m!.from)} to {dayText(m!.to)}, Indian days</p>
            <Numbers m={m!} />
          </div>}
    </div>
  );
}
