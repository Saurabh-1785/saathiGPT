// The left column (section 10.4): every message, and the reply box while this user has the chat.
import { type FormEvent, type KeyboardEvent, useRef, useState } from 'react';
import { fieldError, HttpError } from '../api.ts';
import { type Detail, opsApi, type OpsMessage } from '../ops-api.ts';
import { needsActionHint } from '../takeover-text.ts';
import { useChange, useChanging } from '../use-change.ts';
import { useScrolledToEnd } from '../use-scrolled-to-end.ts';
import { LANGUAGE, say } from '../words.ts';
import { Ago, Button, FIELD, Problem, problemText } from './ui.tsx';

const LANG_CODE: Record<string, string> = { hi: 'hi', ta: 'ta' };
const BUBBLE = { customer: 'border-line bg-white', bot: 'border-transparent bg-accent-soft', team: 'border-accent bg-white' };

function Message({ m }: { m: OpsMessage }) {
  const who = m.from === 'customer' ? 'Customer' : m.from === 'bot' ? 'Bot' : (m.by ?? 'Team');
  return (
    <li className={`flex ${m.from === 'customer' ? 'justify-start' : 'justify-end'}`}>
      <div className={`max-w-[88%] rounded-xl border px-3 py-2 ${BUBBLE[m.from]}`}>
        <p className="msg" lang={LANG_CODE[m.language] ?? 'en'}>{m.text}</p>
        <p className="mt-1 text-[12px] text-soft">
          <span className="font-semibold">{who}</span>, <Ago at={m.at} />, {say(LANGUAGE, m.language)}
        </p>
      </div>
    </li>
  );
}

function ReplyBox({ chat }: { chat: Detail }) {
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const changing = useChanging(chat.id);
  const send = useChange(chat.id, (t: string) => opsApi.send(chat.id, t), () => setText(''));
  const money = chat.approved_replies.find((r) => r.key === 'reply.money');
  const insert = (reply: string) => {
    setText(reply);
    send.reset();
    box.current?.focus();
  };
  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (text.trim() && !changing) send.mutate(text.trim());
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
  };

  const hint = needsActionHint(chat);

  return (
    <form onSubmit={submit} className="space-y-2">
      {hint && <p className="font-semibold">{hint}</p>}
      {send.isError && (
        <Problem>
          {fieldError(send.error, 'text') ?? problemText(send.error)}
          {money && send.error instanceof HttpError && send.error.code === 'blocked_text' && (
            <button type="button" onClick={() => insert(money.text)} className="ml-2 min-h-8 font-semibold text-accent underline">Insert the approved reply</button>
          )}
        </Problem>
      )}
      <textarea ref={box} aria-label="Reply to the customer" placeholder={`Reply in ${say(LANGUAGE, chat.language)}`} rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} className={`${FIELD} block resize-y py-2`} />
      <div className="flex gap-2">
        <select aria-label="Insert approved reply" value="" onChange={(e) => insert(e.target.value)} className={`${FIELD} min-w-0 flex-1`}>
          <option value="">Insert approved reply</option>
          {chat.approved_replies.map((r) => <option key={r.key} value={r.text}>{r.label}</option>)}
        </select>
        <Button type="submit" kind="main" disabled={changing || !text.trim()}>{send.isPending ? 'Sending…' : 'Send'}</Button>
      </div>
    </form>
  );
}

function Footer({ chat }: { chat: Detail }) {
  if (chat.opted_out) return <p className="font-semibold">This customer said STOP. No message can be sent.</p>;
  if (chat.close_reason === 'superseded') return <p className="text-soft">A newer chat was started for this shipment. This one is closed.</p>;
  if (chat.held_by_me) return <ReplyBox chat={chat} />;
  if (chat.mode === 'human') return <p className="text-soft">{chat.holder} has this chat and answers the customer.</p>;
  if (chat.state === 'needs_human') return <p className="text-soft">The bot has stopped here. Take over to answer the customer.</p>;
  return <p className="text-soft">The bot answers this customer. Take over to write yourself.</p>;
}

export function ChatPane({ chat, visible }: { chat: Detail; visible: boolean }) {
  const list = useScrolledToEnd<HTMLDivElement>(chat.messages.length, visible);

  return (
    <div className="flex h-full flex-col">
      <div ref={list} className="min-h-0 flex-1 overflow-auto p-4">
        {chat.messages.length === 0
          ? <p className="py-12 text-center text-soft">No message was sent in this chat.</p>
          : <ol className="space-y-3">{chat.messages.map((m) => <Message key={m.seq} m={m} />)}</ol>}
      </div>
      <div className="shrink-0 border-t border-line bg-white p-3"><Footer chat={chat} /></div>
    </div>
  );
}
