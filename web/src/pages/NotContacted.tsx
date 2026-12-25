// Not contacted (section 10.5): failed deliveries with no chat, why, and Start chat for one at a time.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ago, Button, Empty, Failed, FIELD, Loading, Pager, Problem, problemText, StatusLabel } from '../components/ui.tsx';
import { type NotContacted, opsApi } from '../ops-api.ts';
import { navigate, setParam } from '../router.ts';
import { NOT_CONTACTED, REASON, say } from '../words.ts';

const FILTERS = ['why', 'brand', 'reason'] as const;
const TH = 'border-b border-line px-3 py-2 text-left text-[13px] font-semibold text-soft';
const TD = 'border-b border-line px-3 py-2.5 align-top';

function Why({ s }: { s: NotContacted }) {
  const w = NOT_CONTACTED[s.why]!;
  return <StatusLabel label={w.label} note={w.note} tone={s.why === 'opted_out' ? 'grey' : 'plain'} />;
}

export function NotContactedPage({ params }: { params: URLSearchParams }) {
  const queries = useQueryClient();
  const picked = [...FILTERS, 'page'].flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : []));
  const query = new URLSearchParams([['contacted', 'false'], ...picked]).toString();
  const list = useQuery({ queryKey: ['not-contacted', query], queryFn: () => opsApi.notContacted(query), placeholderData: keepPreviousData });
  const brands = useQuery({ queryKey: ['brands'], queryFn: opsApi.brands });
  // One at a time: every other button waits. Then the new chat opens.
  const start = useMutation({
    mutationFn: (s: NotContacted) => opsApi.startChat(s.id),
    onSuccess: (r) => navigate(`/ops/conversations/${r.conversation_id}`),
    onSettled: () => queries.invalidateQueries({ queryKey: ['not-contacted'] }),
  });
  const select = (key: string, label: string, options: [string, string][]) => (
    <select aria-label={label} value={params.get(key) ?? ''} onChange={(e) => setParam(params, key, e.target.value)} className={`${FIELD} ${params.get(key) ? 'border-accent! bg-accent-soft! font-semibold text-accent!' : ''}`}>
      <option value="">{label}</option>
      {options.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
    </select>
  );
  const startButton = (s: NotContacted) => s.why !== 'opted_out' && (
    <Button className="whitespace-nowrap" disabled={start.isPending} onClick={() => start.mutate(s)}>{start.isPending && start.variables.id === s.id ? 'Starting…' : 'Start chat'}</Button>
  );
  const page = list.data;
  const filtered = FILTERS.some((k) => params.get(k));

  return (
    <div className="pb-6">
      <div className="space-y-3 px-3 py-3">
        <h1 className="text-lg font-semibold">Not contacted</h1>
        <p className="max-w-3xl text-soft">Failed deliveries with no chat yet. Start chat sends the customer the first message now.</p>
        <div className="grid gap-2 sm:grid-cols-3 lg:max-w-3xl">
          {select('why', 'Why not contacted', Object.entries(NOT_CONTACTED).map(([k, w]) => [k, w.label]))}
          {select('brand', 'Brand', (brands.data?.brands ?? []).map((b) => [b.key, b.name]))}
          {select('reason', 'Reason', Object.entries(REASON))}
        </div>
        {start.isError && <Problem>{start.variables?.awb}: {problemText(start.error)}</Problem>}
      </div>
      {list.isPending ? <Loading what="deliveries" />
        : list.isError ? <Failed what="deliveries" error={list.error} onRetry={() => void list.refetch()} />
        : page!.shipments.length === 0 ? <Empty title={filtered ? 'No delivery matches these filters' : 'Everybody was contacted'}>{filtered ? 'Change or clear a filter to see more.' : 'Every open failed delivery has a chat.'}</Empty>
        : (
          <div className={list.isPlaceholderData ? 'opacity-50' : ''}>
            <table className="hidden w-full table-fixed border-separate border-spacing-0 bg-white lg:table">
              <colgroup>{['w-[14%]', 'w-[11%]', 'w-[12%]', '', 'w-[7%]', 'w-[12%]', 'w-[20%]', 'w-[11%]'].map((c, i) => <col key={i} className={c} />)}</colgroup>
              <thead><tr>{['AWB', 'Brand', 'Customer', 'Reason', 'Attempt', 'Failed', 'Why not contacted', ''].map((h, i) => <th key={i} scope="col" className={TH}>{h || <span className="sr-only">Action</span>}</th>)}</tr></thead>
              <tbody>
                {page!.shipments.map((s) => (
                  <tr key={s.id}>
                    <td className={`${TD} font-semibold wrap-anywhere`}>{s.awb}</td>
                    <td className={`${TD} wrap-anywhere`}>{s.brand}</td>
                    <td className={TD}>{s.customer}</td>
                    <td className={TD}>{say(REASON, s.reason_code)}<span className="block text-[13px] text-soft">{s.remark}</span></td>
                    <td className={`${TD} tabular-nums`}>{s.attempt_no}</td>
                    <td className={TD}><Ago at={s.attempted_at} /></td>
                    <td className={TD}><Why s={s} /></td>
                    <td className={TD}>{startButton(s)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="space-y-2 px-3 lg:hidden">
              {page!.shipments.map((s) => (
                <li key={s.id} className="space-y-2 rounded-xl border border-line bg-white p-3">
                  <div className="flex items-baseline justify-between gap-3"><b className="text-base">{s.customer}</b><span className="text-[13px] text-soft"><Ago at={s.attempted_at} /></span></div>
                  <p className="text-[13px] text-soft wrap-anywhere">{s.awb}, {s.brand}</p>
                  <p>{say(REASON, s.reason_code)}, attempt {s.attempt_no}</p>
                  <div className="flex items-end justify-between gap-3"><Why s={s} /><span className="shrink-0">{startButton(s)}</span></div>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-2 px-3 pt-3 text-soft"><Pager page={page!} shown={page!.shipments.length} onPage={(n) => setParam(params, 'page', String(n))} /></div>
          </div>
        )}
    </div>
  );
}
