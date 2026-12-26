// One chat (section 10.4): chat, timeline and shipment, side by side on a wide screen and as tabs on a
// narrow one. Take over and Hand back stand at the top, so they are in reach from every tab.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { HttpError } from '../api.ts';
import { Actions } from '../components/ActionForms.tsx';
import { ChatPane } from '../components/ChatPane.tsx';
import { ShipmentCard } from '../components/ShipmentCard.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { Button, Empty, Failed, Loading, Problem, problemText, StatusLabel } from '../components/ui.tsx';
import { type Detail, type Me, opsApi } from '../ops-api.ts';
import { linkTo, listAddress } from '../router.ts';
import { leaveQuestion } from '../takeover-text.ts';
import { useChange, useChanging } from '../use-change.ts';
import { useScrolledToEnd } from '../use-scrolled-to-end.ts';
import { CLOSED, HANDOFF, OUTCOME, say, STATE } from '../words.ts';

const TABS = [['chat', 'Chat'], ['timeline', 'Timeline'], ['shipment', 'Shipment']] as const;
type Tab = (typeof TABS)[number][0];
const WIDE = window.matchMedia('(min-width: 64rem)');

function useWide(): boolean {
  const [wide, setWide] = useState(WIDE.matches);
  useEffect(() => {
    const changed = () => setWide(WIDE.matches);
    WIDE.addEventListener('change', changed);
    return () => WIDE.removeEventListener('change', changed);
  }, []);
  return wide;
}

function Header({ chat, me }: { chat: Detail; me: Me }) {
  const changing = useChanging(chat.id);
  const takeOver = useChange(chat.id, () => opsApi.takeOver(chat.id));
  const [asking, setAsking] = useState(false);
  const handBack = useChange(chat.id, () => opsApi.handBack(chat.id), () => setAsking(false));
  // Gone by itself when a change is confirmed meanwhile.
  const question = leaveQuestion(chat, 'Hand back');
  const state = STATE[chat.state] ?? { label: chat.state, tone: 'plain' as const };
  const why = chat.state === 'needs_human' ? say(HANDOFF, chat.handoff_reason) : chat.state === 'closed' ? say(CLOSED, chat.close_reason) : chat.state === 'resolved' ? say(OUTCOME, chat.outcome) : '';
  const finished = chat.state === 'closed' || chat.state === 'opted_out';
  const handledBy = chat.mode === 'human' ? `Handled by ${chat.held_by_me ? 'you' : chat.holder}` : finished ? '' : chat.state === 'needs_human' ? 'Handled by nobody yet' : 'Handled by the bot';
  const error = takeOver.error ?? handBack.error;
  return (
    <div className="shrink-0 border-b border-line bg-white px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <a {...linkTo(listAddress())} className="flex min-h-9 items-center font-semibold text-accent">Back<span className="sr-only lg:not-sr-only">&nbsp;to the list</span></a>
        <h1 className="text-lg font-semibold">{chat.shipment.customer}</h1>
        <span className="order-1 flex w-full flex-wrap items-center gap-x-2 gap-y-1 lg:order-none lg:w-auto">
          <StatusLabel {...state} />
          {why && <span className="text-soft">{why}</span>}
          {handledBy && <span className="text-soft lg:ml-2">{handledBy}</span>}
        </span>
        <span className="ml-auto">
          {chat.mode === 'agent' && !chat.opted_out && chat.close_reason !== 'superseded' && (
            <Button kind="main" disabled={changing} onClick={() => takeOver.mutate(undefined)}>{takeOver.isPending ? 'Taking over…' : 'Take over'}</Button>
          )}
          {chat.mode === 'human' && (chat.held_by_me || me.role === 'admin') && (
            <Button disabled={changing || (asking && question !== null)} onClick={() => (question ? setAsking(true) : handBack.mutate(undefined))}>{handBack.isPending ? 'Handing back…' : 'Hand back'}</Button>
          )}
        </span>
      </div>
      {asking && question && (
        <div role="alertdialog" aria-label="Hand back" className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border-l-4 border-ink bg-paper px-3 py-2">
          <p className="mr-auto font-semibold">{question}</p>
          <Button autoFocus onClick={() => setAsking(false)} disabled={changing}>Keep the chat</Button>
          <Button kind="main" onClick={() => handBack.mutate(undefined)} disabled={changing}>Hand back anyway</Button>
        </div>
      )}
      {error && <div className="mt-2"><Problem>{problemText(error)}</Problem></div>}
    </div>
  );
}

export function ConversationPage({ id, me }: { id: string; me: Me }) {
  const wide = useWide();
  const [tab, setTab] = useState<Tab>('chat');
  const chat = useQuery({ queryKey: ['chat', id], queryFn: () => opsApi.conversation(id) });
  const shipmentId = chat.data?.shipment.id;
  const timeline = useQuery({ queryKey: ['timeline', shipmentId], queryFn: () => opsApi.timeline(shipmentId!), enabled: shipmentId !== undefined });

  const timelineBox = useScrolledToEnd<HTMLElement>(timeline.data?.events.length ?? 0, wide || tab === 'timeline');

  // A chat that was loaded stays on the screen when a later reload fails, with a line that says so.
  if (!chat.data) {
    if (chat.isPending) return <Loading what="the chat" />;
    if (chat.error instanceof HttpError && chat.error.status === 404) {
      return <Empty title="There is no such chat"><a {...linkTo(listAddress())} className="font-semibold text-accent underline">Back to the list</a></Empty>;
    }
    return <Failed what="the chat" error={chat.error} onRetry={() => void chat.refetch()} />;
  }
  const c = chat.data;
  const shown = (t: Tab) => wide || tab === t;
  const column = (t: Tab) => `min-h-0 ${shown(t) ? '' : 'hidden'}`;

  return (
    <div className="flex h-full flex-col">
      <Header chat={c} me={me} />
      {chat.isError && (
        <p role="alert" className="shrink-0 bg-ink px-4 py-2 font-semibold text-white">
          This chat may be out of date. {problemText(chat.error)}
          <button type="button" onClick={() => void chat.refetch()} className="ml-3 min-h-8 underline">Try again</button>
        </p>
      )}
      <div role="group" aria-label="Parts of this chat" className="flex shrink-0 border-b border-line bg-white lg:hidden">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)} className={`min-h-11 flex-1 border-b-2 font-semibold ${tab === key ? 'border-accent text-accent' : 'border-transparent text-soft'}`}>{label}</button>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)] lg:divide-x lg:divide-line">
        <section aria-label="Chat" className={column('chat')}><ChatPane chat={c} visible={shown('chat')} /></section>
        <section ref={timelineBox} aria-label="Timeline" className={`${column('timeline')} overflow-auto`}>
          {timeline.data ? <Timeline events={timeline.data.events} writes={c.writes} />
            : timeline.isError ? <Failed what="the timeline" error={timeline.error} onRetry={() => void timeline.refetch()} />
            : <Loading what="the timeline" />}
        </section>
        <section aria-label="Shipment" className={`${column('shipment')} overflow-auto bg-white`}><ShipmentCard chat={c} actions={<Actions chat={c} isAdmin={me.role === 'admin'} />} /></section>
      </div>
    </div>
  );
}
