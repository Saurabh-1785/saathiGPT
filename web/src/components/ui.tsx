// The console's small parts: buttons, status labels, times, and the empty, loading and error states.
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useState } from 'react';
import { fieldError, HttpError } from '../api.ts';
import { ago, fullTime, type Tone } from '../words.ts';

const BUTTON = {
  main: 'bg-accent text-white hover:bg-accent-deep disabled:bg-accent/45',
  plain: 'border border-line bg-white text-ink hover:border-accent hover:text-accent disabled:text-soft/70 disabled:hover:border-line',
};

export function Button({ kind = 'plain', className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: keyof typeof BUTTON }) {
  return <button type="button" {...rest} className={`inline-flex min-h-10 items-center justify-center rounded-lg px-3.5 font-semibold lg:min-h-9 ${BUTTON[kind]} ${className}`} />;
}

export const FIELD = 'min-h-10 w-full rounded-lg border border-line bg-white px-2.5 text-[16px] text-ink lg:min-h-9 lg:text-[14px]';

const TONE: Record<Tone, string> = {
  red: 'bg-red-soft text-red', amber: 'bg-amber-soft text-amber', green: 'bg-green-soft text-green', grey: 'bg-grey-soft text-grey',
  plain: 'border border-line bg-white text-ink',
};

export function StatusLabel({ label, tone, note }: { label: string; tone: Tone; note?: string }) {
  return (
    <span className="inline-block">
      <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[13px] font-semibold whitespace-nowrap ${TONE[tone]}`}>
        {tone !== 'plain' && <span className={`size-1.5 rounded-full bg-current ${tone === 'amber' ? 'wait' : ''}`} />}
        {label}
      </span>
      {note && <span className="mt-0.5 block text-[13px] text-soft">{note}</span>}
    </span>
  );
}

function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => new Date().getTime());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().getTime()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  // A time newer than the last tick would read as the future.
  return Math.max(now, new Date().getTime());
}

export function Ago({ at, bare = false }: { at: string; bare?: boolean }) {
  return (
    <time dateTime={at} title={fullTime(at)}>
      {ago(at, useNow(), bare)}
    </time>
  );
}

export function problemText(e: unknown): string {
  if (!(e instanceof HttpError) || e.status === 0) return 'No answer from the server. Check your connection.';
  return e.status === 413 ? 'This text is too long. Make it shorter.' : e.message;
}

// What the server said about one field, right below that field.
export function FieldProblem({ error, field }: { error: unknown; field: string }) {
  const text = fieldError(error, field);
  return text ? <span role="alert" className="mt-1 block border-l-4 border-ink pl-2 font-medium">{text}</span> : null;
}

// The rest: anything that is not already said at one of these fields.
export function FormProblem({ error, fields = [] }: { error: unknown; fields?: string[] }) {
  return error && !fields.some((f) => fieldError(error, f)) ? <Problem>{problemText(error)}</Problem> : null;
}

// A problem with what was just tried. In ink, not red: red is only for "needs a person".
export function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-lg border-l-4 border-ink bg-paper px-3 py-2 font-medium">
      {children}
    </p>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <p role="status" className="wait px-4 py-16 text-center text-soft">
      Loading {what}…
    </p>
  );
}

export function Failed({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  // A wrong value in the page address, for example an old or edited link. Trying again cannot help.
  if (error instanceof HttpError && error.status === 400) {
    return <Empty title="A filter in the page address is not valid"><p role="alert">{error.message} Change the filters, or open the page again from the menu.</p></Empty>;
  }
  return (
    <div role="alert" className="px-4 py-16 text-center">
      <p className="text-base font-semibold">{`Could not load ${what}`}</p>
      <p className="mt-1 text-soft">{problemText(error)}</p>
      <Button className="mt-4" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-4 py-16 text-center">
      <p className="text-base font-semibold">{title}</p>
      {children && <div className="mt-1 text-soft">{children}</div>}
    </div>
  );
}

export function Pager({ page, shown, onPage }: { page: { total: number; page: number; per_page: number }; shown: number; onPage: (page: number) => void }) {
  const first = (page.page - 1) * page.per_page + 1;
  return (
    <>
      <span className="tabular-nums">{shown ? `${first} to ${first + shown - 1} of ${page.total}` : `${page.total} in all`}</span>
      {page.total > page.per_page && (
        <span className="ml-auto flex gap-2">
          <Button disabled={page.page === 1} onClick={() => onPage(page.page - 1)}>Previous</Button>
          <Button disabled={page.page * page.per_page >= page.total} onClick={() => onPage(page.page + 1)}>Next</Button>
        </span>
      )}
    </>
  );
}
