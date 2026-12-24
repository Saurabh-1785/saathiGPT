// One chat message. Text is always set as text, never as HTML.
import type { From } from '../api.ts';

// The script decides the line height (styles.css), so Hindi and Tamil vowel signs never touch.
function scriptOf(text: string): 'ta' | 'hi' | 'en' {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  return 'en';
}

const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
export const timeOf = (iso: string) => clock.format(new Date(iso));

export type BubbleProps = {
  from: From;
  text: string;
  at?: string;
  status?: 'sending' | 'failed';
  onRetry?: () => void;
  words: { sending: string; failed: string; retry: string; team: string };
};

export function Bubble({ from, text, at, status, onRetry, words }: BubbleProps) {
  const mine = from === 'me';
  const shape = mine ? 'rounded-br-md bg-mine' : 'rounded-bl-md bg-white';
  return (
    <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[85%] rounded-2xl px-3.5 pt-2 pb-1.5 shadow-sm ${shape} ${from === 'team' ? 'border-l-4 border-amber' : ''}`}>
        {from === 'team' && <p className="mb-0.5 text-xs font-semibold text-amber-deep">{words.team}</p>}
        {/* An opening in two languages is two paragraphs; each gets its own script. */}
        {text.split(/\n{2,}/).map((part, i) => (
          <p key={i} lang={scriptOf(part)} className={`msg text-[16px] ${i ? 'mt-3' : ''}`}>
            {part}
          </p>
        ))}
        <div className="mt-1 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-[11px] text-ink-soft/80">
          {status === 'sending' && <span>{words.sending}</span>}
          {status === 'failed' && <span className="font-medium text-red-700">{words.failed}</span>}
          {status === 'failed' && onRetry && (
            <button type="button" onClick={onRetry} className="min-h-8 rounded-full bg-ink px-3 text-xs font-semibold text-white active:bg-ink-soft">
              {words.retry}
            </button>
          )}
          {at && !status && <time dateTime={at}>{timeOf(at)}</time>}
        </div>
      </div>
    </div>
  );
}

export function Typing({ label }: { label: string }) {
  return (
    <div className="flex justify-start" role="status" aria-label={label}>
      <div className="flex gap-1 rounded-2xl rounded-bl-md bg-white px-4 py-3 shadow-sm">
        {[0, 1, 2].map((i) => (
          <span key={i} className="dot size-2 rounded-full bg-ink-soft" style={{ animationDelay: `${i * 0.2}s` }} />
        ))}
      </div>
    </div>
  );
}
