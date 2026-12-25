// The home screen (section 10.3): which customer needs a person right now? A table on a wide screen,
// cards on a phone. Filters and paging run on the server.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Filters, setAddress } from '../components/Filters.tsx';
import { Ago, Button, Empty, Failed, Loading, StatusLabel } from '../components/ui.tsx';
import { apiQuery, FILTERS, viewOf, VIEWS, withFilter } from '../list-query.ts';
import { opsApi, type Row } from '../ops-api.ts';
import { linkTo } from '../router.ts';
import { CLOSED, HANDOFF, LANGUAGE, OUTCOME, REASON, say, STATE } from '../words.ts';

const open = (r: Row) => linkTo(`/ops/conversations/${r.id}`);

function Status({ r }: { r: Row }) {
  const s = STATE[r.state] ?? { label: r.state, tone: 'plain' as const };
  const note = r.state === 'needs_human' ? say(HANDOFF, r.handoff_reason) : r.state === 'closed' ? say(CLOSED, r.close_reason) : r.state === 'resolved' ? say(OUTCOME, r.outcome) : '';
  return <StatusLabel {...s} {...(note ? { note } : {})} />;
}

function LastMessage({ r }: { r: Row }) {
  if (!r.last_message) return <span className="text-soft">No message yet</span>;
  const { from, by, text } = r.last_message;
  return (
    <>
      <span className="font-semibold">{from === 'customer' ? 'Customer' : from === 'bot' ? 'Bot' : by}: </span>
      <span className="msg">{text}{[...text].length === 80 ? '…' : ''}</span>
    </>
  );
}

const Waiting = ({ r }: { r: Row }) => (r.waiting_since ? <span className="font-semibold whitespace-nowrap tabular-nums"><Ago at={r.waiting_since} bare /></span> : <span className="text-soft">Not waiting</span>);
const holder = (r: Row) => (r.mode === 'human' ? r.holder : 'Bot');

const TH = 'sticky top-0 border-b border-line bg-paper px-3 py-2 text-left text-[13px] font-semibold text-soft';
const TD = 'border-b border-line px-3 py-2.5 align-top';

function Table({ rows }: { rows: Row[] }) {
  return (
    <table className="hidden w-full table-fixed border-separate border-spacing-0 bg-white lg:table">
      <colgroup>
        {['w-[11%]', 'w-[12%]', 'w-[17%]', 'w-[7.5%]', 'w-[16.5%]', '', 'w-[9.5%]', 'w-[8.5%]'].map((w, i) => <col key={i} className={w} />)}
      </colgroup>
      <thead>
        <tr>{['Customer', 'AWB and brand', 'Problem', 'Language', 'Status', 'Last message', 'Waiting', 'Handled by'].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="relative hover:bg-accent-soft/60">
            <td className={TD}>
              {/* The link covers the whole row. */}
              <a {...open(r)} className="font-semibold after:absolute after:inset-0">{r.customer}</a>
              <span className="block text-[13px] text-soft tabular-nums">{r.phone}</span>
            </td>
            <td className={`${TD} wrap-anywhere`}>{r.awb}<span className="block text-[13px] text-soft">{r.brand}</span></td>
            <td className={TD}>{say(REASON, r.reason_code)}<span className="block text-[13px] text-soft">{r.remark}</span></td>
            <td className={TD}>{say(LANGUAGE, r.language)}</td>
            <td className={TD}><Status r={r} /></td>
            <td className={TD}><LastMessage r={r} /></td>
            <td className={TD}><Waiting r={r} /></td>
            <td className={`${TD} wrap-anywhere`}>{holder(r)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Cards({ rows }: { rows: Row[] }) {
  return (
    <ul className="space-y-2 px-3 lg:hidden">
      {rows.map((r) => (
        <li key={r.id} className="relative rounded-xl border border-line bg-white p-3">
          <div className="flex items-baseline justify-between gap-3">
            <a {...open(r)} className="text-base font-semibold after:absolute after:inset-0">{r.customer}</a>
            <Waiting r={r} />
          </div>
          <p className="text-[13px] text-soft">{r.awb}, {r.brand}</p>
          <div className="mt-2 flex items-start justify-between gap-3">
            <Status r={r} />
            <span className="text-right text-[13px] text-soft">{say(LANGUAGE, r.language)}<br />{holder(r)}</span>
          </div>
          <p className="mt-2">{say(REASON, r.reason_code)}</p>
          <p className="mt-1 text-[13px] text-soft"><LastMessage r={r} /></p>
        </li>
      ))}
    </ul>
  );
}

export function ListPage({ params, needsPerson }: { params: URLSearchParams; needsPerson: number }) {
  const view = viewOf(params);
  const query = apiQuery(params);
  const list = useQuery({ queryKey: ['list', query], queryFn: () => opsApi.conversations(query), placeholderData: keepPreviousData });
  const newest = params.get('sort') === 'newest';
  const filtered = FILTERS.some((key) => params.get(key)) || Boolean(params.get('q'));
  const page = list.data;
  const first = page ? (page.page - 1) * page.per_page + 1 : 0;

  return (
    <div className="pb-6">
      <h1 className="sr-only">Conversations</h1>
      <div className="flex gap-1 overflow-x-auto border-b border-line bg-white px-3" role="group" aria-label="Quick views">
        {VIEWS.map((v) => (
          <button key={v.key} type="button" aria-pressed={v.key === view} onClick={() => setAddress(withFilter(params, 'view', v.key))} className={`min-h-11 shrink-0 border-b-2 px-3 font-semibold ${v.key === view ? 'border-accent text-accent' : 'border-transparent text-soft hover:text-ink'}`}>
            {v.label}{v.key === 'needs' ? ` (${needsPerson})` : ''}
          </button>
        ))}
      </div>
      <div className="px-3 py-3"><Filters params={params} /></div>

      {list.isPending ? <Loading what="conversations" />
        : list.isError ? <Failed what="conversations" error={list.error} onRetry={() => void list.refetch()} />
        : page!.conversations.length === 0 ? (
          <Empty title={filtered ? 'No conversation matches these filters' : view === 'needs' ? 'No customer needs a person right now' : 'No conversations here yet'}>
            {filtered ? 'Change or clear a filter to see more.' : view === 'needs' ? 'New ones appear here by themselves.' : null}
          </Empty>
        ) : (
          <div className={list.isPlaceholderData ? 'opacity-50' : ''}>
            <Table rows={page!.conversations} />
            <Cards rows={page!.conversations} />
          </div>
        )}

      {page && page.total > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 pt-3 text-soft">
          <span className="tabular-nums">{page.conversations.length ? `${first} to ${first + page.conversations.length - 1} of ${page.total}` : `${page.total} in all`}</span>
          <button type="button" onClick={() => setAddress(withFilter(params, 'sort', newest ? '' : 'newest'))} className="min-h-10 font-semibold text-accent underline">
            {newest ? 'Show longest waiting first' : 'Show newest first'}
          </button>
          {page.total > page.per_page && (
            <span className="ml-auto flex gap-2">
              <Button disabled={page.page === 1} onClick={() => setAddress(withFilter(params, 'page', String(page.page - 1)))}>Previous</Button>
              <Button disabled={page.page * page.per_page >= page.total} onClick={() => setAddress(withFilter(params, 'page', String(page.page + 1)))}>Next</Button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
