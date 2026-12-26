// /demo (section 9.5): a judge makes a test NDR in our sandbox tenant and opens its chat.
// The server tries again by itself, and uses a saved parcel when the TMS cannot make one; the button is
// disabled while it runs.
import { type FormEvent, useState } from 'react';
import { demoNameProblem } from '../../../src/rules/demo-name.ts';
import { createDemo, type DemoResult, fieldError, HttpError } from '../api.ts';
import { type DemoReason, exampleReply, MUMBAI_PINCODE, weekdayInIndia } from '../demo-examples.ts';

const REASONS = [
  { code: 'CUSTOMER_NOT_REACHABLE', label: 'Customer not reachable', hint: 'Courier could not reach the customer' },
  { code: 'ADDRESS_ISSUE', label: 'Address problem', hint: 'House number, landmark or pincode missing' },
  { code: 'FUTURE_DELIVERY_REQUESTED', label: 'Asked for a later day', hint: 'Customer wants another day' },
  { code: 'COD_NOT_READY', label: 'Cash not ready', hint: 'Can switch to online payment' },
  { code: 'CUSTOMER_REFUSED', label: 'Customer refused', hint: 'May want a return, or did not order' },
] as const;

const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'हिन्दी' },
  { code: 'ta', label: 'தமிழ்' },
  { code: null, label: 'Not set' },
] as const;

type Lang = (typeof LANGUAGES)[number]['code'];

// A reply the judge can copy as the customer's first answer, in the chosen language.
function Example({ reason, language }: { reason: DemoReason; language: Lang }) {
  const [copied, setCopied] = useState(false);
  const text = exampleReply(reason, language, weekdayInIndia(new Date()));
  const copy = () =>
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <div className="rounded-xl border border-amber/60 bg-amber/10 p-3">
      <p className="text-sm font-medium">
        {reason === 'ADDRESS_ISSUE'
          ? `Sandbox customers are in Mumbai. When the chat asks for the full address, you can send this one (pincode ${MUMBAI_PINCODE} is served):`
          : 'An example first reply you can send:'}
      </p>
      <div className="mt-2 flex items-start gap-2">
        <p className="msg flex-1 rounded-lg bg-white px-3 py-2 text-[15px]">{text}</p>
        <button type="button" onClick={copy} className="min-h-10 shrink-0 rounded-lg border border-ink/20 bg-white px-3 text-sm font-semibold">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

function problem(e: unknown): string {
  if (!(e instanceof HttpError) || e.status === 0) return 'No answer from the server. Check your connection and try again.';
  if (e.status === 404) return 'The demo is switched off on this server.';
  return e.message;
}

export function DemoPage() {
  const [reason, setReason] = useState<DemoReason>('CUSTOMER_NOT_REACHABLE');
  const [language, setLanguage] = useState<Lang>('en');
  const [name, setName] = useState('Test Customer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [result, setResult] = useState<DemoResult | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const customer_name = name.trim() || 'Test Customer';
    const wrong = demoNameProblem(customer_name);
    setNameError(wrong);
    setError(null);
    if (wrong) return;
    setBusy(true);
    try {
      setResult(await createDemo({ reason_code: reason, language, customer_name }));
    } catch (err) {
      const atName = fieldError(err, 'customer_name');
      if (atName) setNameError(atName);
      else setError(problem(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-full bg-paper font-sans text-ink">
      <header className="bg-ink px-4 py-5 text-white">
        <div className="mx-auto max-w-xl">
          <p className="text-xs font-semibold tracking-wide text-amber uppercase">Dellivery NDR Rescue</p>
          <h1 className="mt-1 text-2xl font-semibold">Try the chat</h1>
          <p className="mt-2 text-sm text-white/80">
            This makes a test failed delivery in our TMS sandbox and opens the chat the customer would get. Answer as the
            customer, in English, Hinglish, Hindi or Tamil.
          </p>
        </div>
      </header>

      <main className="mx-auto max-w-xl p-4">
        {result ? (
          <section className="rounded-2xl bg-white p-5 shadow-sm">
            <h2 className="text-lg font-semibold">{result.notice ? 'Test parcel ready' : 'Test NDR created'}</h2>
            {result.notice && <p role="status" className="mt-2 rounded-xl border border-amber/60 bg-amber/10 p-3 text-sm">{result.notice}</p>}
            <p className="mt-1 text-sm text-ink-soft">
              AWB <span className="font-mono">{result.awb}</span>
            </p>
            <div className="mt-4">
              {reason === 'ADDRESS_ISSUE' && result.city && result.city !== 'Mumbai'
                ? <p className="rounded-xl border border-amber/60 bg-amber/10 p-3 text-sm">This parcel is in {result.city}. When the chat asks for the full address, give one in {result.city}, with a pincode of that city.</p>
                : <Example reason={reason} language={language} />}
            </div>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <a href={result.chat_url} className="grid min-h-12 flex-1 place-items-center rounded-2xl bg-amber-deep px-4 font-semibold text-white">
                Open the customer chat
              </a>
              <a href={result.console_url} className="grid min-h-12 flex-1 place-items-center rounded-2xl border border-ink/20 px-4 font-semibold">
                Open it in the console
              </a>
            </div>
            <button type="button" onClick={() => setResult(null)} className="mt-4 text-sm font-medium text-ink-soft underline">
              Make another
            </button>
          </section>
        ) : (
          <form onSubmit={submit} className="space-y-5 rounded-2xl bg-white p-5 shadow-sm">
            <fieldset>
              <legend className="mb-2 font-semibold">Why did the delivery fail?</legend>
              <div className="space-y-2">
                {REASONS.map((r) => (
                  <label key={r.code} className={`flex cursor-pointer gap-3 rounded-xl border p-3 ${reason === r.code ? 'border-ink bg-mine' : 'border-black/10'}`}>
                    <input type="radio" name="reason" value={r.code} checked={reason === r.code} onChange={() => setReason(r.code)} className="mt-1 accent-ink" />
                    <span>
                      <span className="block font-medium">{r.label}</span>
                      <span className="block text-sm text-ink-soft">{r.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset>
              <legend className="mb-2 font-semibold">Customer's language in the TMS</legend>
              <div className="grid grid-cols-4 gap-2">
                {LANGUAGES.map((l) => (
                  <label key={String(l.code)} className={`grid min-h-11 cursor-pointer place-items-center rounded-xl border px-1 text-center text-sm ${language === l.code ? 'border-ink bg-mine font-semibold' : 'border-black/10'}`}>
                    <input type="radio" name="language" className="sr-only" checked={language === l.code} onChange={() => setLanguage(l.code)} />
                    {l.label}
                  </label>
                ))}
              </div>
              <p className="mt-2 text-xs text-ink-soft">“Not set”: the city decides. Sandbox customers are in Mumbai, so the first message is Hindi, then English.</p>
            </fieldset>

            <Example reason={reason} language={language} />

            <label className="block">
              <span className="mb-1 block font-semibold">Customer name</span>
              <input
                value={name}
                maxLength={60}
                aria-invalid={nameError !== null}
                aria-describedby={nameError ? 'name-error' : undefined}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameError(null);
                }}
                className="min-h-11 w-full rounded-xl border border-black/10 bg-paper px-3 text-[16px] outline-none focus:border-ink-soft"
              />
              {nameError && <span id="name-error" role="alert" className="mt-1 block text-sm font-medium text-red-800">{nameError}</span>}
            </label>

            {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}

            <button type="submit" disabled={busy} className="min-h-12 w-full rounded-2xl bg-amber-deep font-semibold text-white disabled:opacity-50">
              {busy ? 'Creating…' : 'Create test NDR and open chat'}
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
