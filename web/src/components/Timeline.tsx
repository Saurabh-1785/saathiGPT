// The middle column (section 10.4): every event of the shipment, oldest first, in plain words. The first
// event of a TMS write also shows how that write stands now.
import type { TimelineEvent, Write } from '../ops-api.ts';
import { answersOf, describe } from '../timeline-text.ts';
import { changeText, CONFIRMED_BY, say, WRITE_STATUS } from '../words.ts';
import { Ago, StatusLabel } from './ui.tsx';

const DOT = { red: 'bg-red', amber: 'bg-amber', green: 'bg-green', grey: 'bg-grey', plain: 'bg-line' };

function WriteCard({ write, events }: { write: Write; events: TimelineEvent[] }) {
  const answers = answersOf(write, events);
  // A person looked in the TMS and did not find it: the TMS never refused it.
  const notFound = events.find((e) => e.write === write.id && e.type === 'tms_write_rejected' && e.actor === 'human');
  const s = notFound ? { label: `Not in the TMS, checked by ${notFound.by}`, tone: 'grey' as const } : WRITE_STATUS[write.status] ?? { label: write.status, tone: 'plain' as const };
  return (
    <div className="mt-1.5 rounded-lg border border-line bg-white p-3">
      <p className="font-semibold wrap-anywhere">{changeText(write)}</p>
      <div className="mt-1.5"><StatusLabel {...s} /></div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[13px]">
        <dt className="text-soft">Tries</dt>
        <dd className="tabular-nums">{write.attempts}</dd>
        {answers.length > 0 && <><dt className="text-soft">TMS answers</dt><dd>{answers.join(', then ')}</dd></>}
        {write.confirmed_by && <><dt className="text-soft">Confirmed</dt><dd>{say(CONFIRMED_BY, write.confirmed_by)}</dd></>}
        <dt className="text-soft">Key ends in</dt>
        <dd className="font-mono">{write.id}</dd>
      </dl>
    </div>
  );
}

function ReadDetails({ data }: { data: TimelineEvent['data'] }) {
  return (
    <details className="mt-0.5 text-[13px] text-soft">
      <summary className="font-semibold text-accent">Show details</summary>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3">
        <dt>Labels</dt><dd className="font-mono text-ink">{(data.intents as string[] | undefined)?.join(', ') || 'none'}</dd>
        <dt>Reader</dt><dd className="text-ink">{data.reader === 'llm' ? 'Sarvam' : 'Our own reader'} ({data.reader})</dd>
        <dt>Confidence</dt><dd className="text-ink">{data.confidence}</dd>
      </dl>
    </details>
  );
}

export function Timeline({ events, writes }: { events: TimelineEvent[]; writes: Write[] }) {
  const byKey = new Map(writes.map((w) => [w.id, w]));
  const firstOf = new Map<string, string>();
  for (const e of events) if (e.write && !firstOf.has(e.write)) firstOf.set(e.write, e.id);
  // Saved but not sent yet, so no event names it.
  const waiting = writes.filter((w) => !firstOf.has(w.id));

  return (
    <ol className="p-4">
      {events.map((e) => {
        const write = e.write ? byKey.get(e.write) : undefined;
        const line = describe(e);
        return (
          <li key={e.id} className="relative border-l-2 border-line pb-4 pl-4 last:pb-0">
            <span className={`absolute top-1.5 -left-[5px] size-2 rounded-full ${DOT[line.tone ?? 'plain']}`} />
            <p className="text-[13px] text-soft tabular-nums"><Ago at={e.at} /></p>
            <p className="font-semibold">{line.title}</p>
            {line.quote && <p className="msg text-soft">“{line.quote}”</p>}
            {line.note && <p className="wrap-anywhere text-soft">{line.note}</p>}
            {e.type === 'message_read' && <ReadDetails data={e.data} />}
            {write && firstOf.get(write.id) === e.id && <WriteCard write={write} events={events} />}
          </li>
        );
      })}
      {waiting.map((w) => <li key={w.id} className="pt-4"><WriteCard write={w} events={events} /></li>)}
    </ol>
  );
}
