// The customer chat at /c/{token} (section 9.4). Phone first.
// - Every word on the page comes from PAGE_TEXT in src/chat/page-text.ts (rule 4).
// - A message shows "sending", then its time, or "not sent" with a retry button. A retry sends the
//   same client_msg_id, so the server handles it once (it answers the first result again).
// - A message that is too long comes back into the box with the reason, because a retry cannot help.
// - It checks for new messages every 3 seconds while the tab is visible, so a late confirmation
//   after "noted" appears by itself.
// - After STOP the box is replaced by a closed notice.
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PAGE_TEXT } from '../../../src/chat/page-text.ts';
import { type Chat, chatApi, type ChatLang, type ChatMessage, HttpError, isTooLong } from '../api.ts';
import { Bubble, Typing } from '../components/Bubble.tsx';

type Pending = { id: string; text: string; status: 'sending' | 'failed' };
type Phase = 'loading' | 'ready' | 'not_found' | 'failed';
type Info = Omit<Chat, 'messages'>;

const CHECK_EVERY_MS = 3000;
let made = 0;
const newMessageId = () => `c-${Date.now().toString(36)}-${(++made).toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

function byOrder(a: ChatMessage, b: ChatMessage) {
  return a.seq - b.seq;
}

export function ChatPage({ token }: { token: string }) {
  const api = useMemo(() => chatApi(token), [token]);
  const [phase, setPhase] = useState<Phase>('loading');
  const [info, setInfo] = useState<Info | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [draft, setDraft] = useState('');
  const [tooLong, setTooLong] = useState(false);
  const lastSeq = useRef(0);
  const endRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);

  const lang: ChatLang = info?.language ?? 'en';
  const t = (key: keyof typeof PAGE_TEXT) => PAGE_TEXT[key][lang];
  const words = { sending: t('sending'), failed: t('failed'), retry: t('retry'), team: t('team') };

  // Saved messages by seq. A saved message of ours replaces its unsent bubble.
  const merge = useCallback((incoming: ChatMessage[]) => {
    if (!incoming.length) return;
    setMessages((prev) => {
      const bySeq = new Map(prev.map((m) => [m.seq, m]));
      for (const m of incoming) bySeq.set(m.seq, m);
      return [...bySeq.values()].sort(byOrder);
    });
    const saved = new Set(incoming.map((m) => m.client_msg_id).filter(Boolean));
    if (saved.size) setPending((prev) => prev.filter((p) => !saved.has(p.id)));
    lastSeq.current = Math.max(lastSeq.current, ...incoming.map((m) => m.seq));
  }, []);

  const load = useCallback(async () => {
    try {
      const { messages: all, ...rest } = await api.load();
      setInfo(rest);
      merge(all);
      setPhase('ready');
      document.documentElement.lang = rest.language === 'hinglish' ? 'en' : rest.language;
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) setPhase('not_found');
      else setPhase((p) => (p === 'ready' ? p : 'failed'));
    }
  }, [api, merge]);

  useEffect(() => {
    void load();
  }, [load]);

  // New messages every 3 seconds while the tab is visible; at once when it becomes visible again.
  useEffect(() => {
    if (phase !== 'ready') return;
    let timer: number | undefined;
    let busy = false;
    let stopped = false;
    const check = async () => {
      window.clearTimeout(timer);
      if (busy || stopped || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const r = await api.since(lastSeq.current);
        // A takeover changes the header at once, also with no new message.
        setInfo((c) => (c && c.writer !== r.writer ? { ...c, writer: r.writer } : c));
        if (r.messages.length) {
          merge(r.messages);
          // A STOP may have changed the box.
          void load();
        }
      } catch {
        // Offline for a moment: the next check tries again.
      } finally {
        busy = false;
        if (!stopped) timer = window.setTimeout(check, CHECK_EVERY_MS);
      }
    };
    timer = window.setTimeout(check, CHECK_EVERY_MS);
    const onVisible = () => void check();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [phase, api, merge, load]);

  const post = useCallback(
    async (p: { id: string; text: string }) => {
      setPending((prev) => prev.map((x) => (x.id === p.id ? { ...x, status: 'sending' } : x)));
      try {
        const r = await api.send(p.text, p.id);
        merge([{ seq: r.accepted_seq, from: 'me', text: p.text, at: new Date().toISOString(), client_msg_id: p.id }, ...r.messages]);
        void load();
      } catch (e) {
        if (isTooLong(e)) {
          setPending((prev) => prev.filter((x) => x.id !== p.id));
          setDraft((typed) => (typed ? `${p.text}\n${typed}` : p.text));
          setTooLong(true);
          return;
        }
        setPending((prev) => prev.map((x) => (x.id === p.id ? { ...x, status: 'failed' } : x)));
        if (e instanceof HttpError && e.status === 409) setInfo((c) => c && { ...c, can_write: false });
      }
    },
    [api, merge, load],
  );

  function submit(e?: FormEvent) {
    e?.preventDefault();
    const text = draft.trim().slice(0, 2000);
    if (!text) return;
    const p = { id: newMessageId(), text };
    setDraft('');
    setTooLong(false);
    setPending((prev) => [...prev, { ...p, status: 'sending' }]);
    void post(p);
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Not while an Indic keyboard is still composing a letter.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  // The box grows with the text, up to about five lines.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 140)}px`;
  }, [draft]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, pending.length]);

  if (phase !== 'ready' || !info) {
    return (
      <main className="grid h-full place-items-center p-6 text-center font-sans">
        {phase === 'loading' ? (
          <Typing label="…" />
        ) : (
          <div className="max-w-xs rounded-2xl bg-white p-5 shadow-sm">
            <p className="msg text-[16px]">{t(phase === 'not_found' ? 'not_found' : 'load_failed')}</p>
            {phase === 'failed' && (
              <button type="button" onClick={() => void load()} className="mt-4 min-h-11 rounded-2xl bg-ink px-5 font-semibold text-white">
                {t('try_again')}
              </button>
            )}
          </div>
        )}
      </main>
    );
  }

  const waiting = pending.some((p) => p.status === 'sending');
  return (
    <div className="mx-auto flex h-dvh max-w-xl flex-col bg-paper font-sans">
      <header className="flex items-center gap-3 bg-ink px-3 pb-2.5 text-white shadow-md" style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top))' }}>
        <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-amber text-lg font-bold text-ink" aria-hidden="true">
          {info.brand.slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-[17px] leading-tight font-semibold">{info.brand}</h1>
          <p className="truncate text-[13px] text-white/80">{info.writer === 'team' ? t('team') : t('assistant')}</p>
        </div>
      </header>

      <main className="flex-1 space-y-2 overflow-y-auto px-3 py-3" role="log" aria-live="polite">
        {info.item && <p className="mx-auto mb-1 w-fit max-w-full truncate rounded-full bg-white/70 px-3 py-1 text-xs text-ink-soft">{info.item}</p>}
        {messages.map((m) => (
          <Bubble key={m.seq} from={m.from} text={m.text} at={m.at} words={words} />
        ))}
        {pending.map((p) => (
          <Bubble key={p.id} from="me" text={p.text} status={p.status} words={words} {...(info.can_write ? { onRetry: () => void post(p) } : {})} />
        ))}
        {waiting && <Typing label={t('typing')} />}
        <div ref={endRef} />
      </main>

      {info.can_write ? (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-2 border-t border-black/5 bg-white px-2 pt-2" style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}>
          {tooLong && <p id="too-long" role="alert" className="msg w-full px-2 text-sm font-medium text-red-700">{t('too_long')}</p>}
          <textarea
            ref={boxRef}
            rows={1}
            value={draft}
            maxLength={2000}
            enterKeyHint="send"
            placeholder={t('placeholder')}
            aria-label={t('placeholder')}
            aria-invalid={tooLong}
            aria-describedby={tooLong ? 'too-long' : undefined}
            onChange={(e) => {
              setDraft(e.target.value);
              setTooLong(false);
            }}
            onKeyDown={onKey}
            className="min-h-11 min-w-0 flex-1 resize-none rounded-2xl border border-black/10 bg-paper px-4 py-2.5 text-[16px] leading-snug outline-none focus:border-ink-soft"
          />
          <button type="submit" disabled={!draft.trim()} className="h-11 shrink-0 rounded-2xl bg-amber-deep px-4 font-semibold text-white disabled:opacity-40">
            {t('send')}
          </button>
        </form>
      ) : (
        <p className="msg border-t border-black/5 bg-white px-4 pt-3 text-center text-sm text-ink-soft" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
          {t('closed')}
        </p>
      )}
    </div>
  );
}
