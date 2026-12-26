// The project page at /. The demo sign-in comes from the server's environment, never from this file.
import { useEffect, useState } from 'react';
import { call } from '../api.ts';

type Home = { demo_page: boolean; demo_sign_in: { email: string; password: string } | null };
const GITHUB = 'https://github.com/Saurabh-1785/PahunchaDo';

function Copyable({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard?.writeText(value).then(() => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  });
  return (
    <div className="flex flex-wrap items-center gap-x-3">
      <dt className="w-20 text-soft">{label}</dt>
      <dd className="font-mono wrap-anywhere">{value}</dd>
      <button type="button" onClick={copy} aria-label={`Copy the ${label.toLowerCase()}`} className="min-h-10 font-semibold text-accent underline">{copied ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

const LINK = 'grid min-h-12 place-items-center rounded-lg px-4 text-center text-base font-semibold';

export function HomePage() {
  const [home, setHome] = useState<Home | 'failed' | null>(null);
  useEffect(() => {
    call<Home>('GET', '/api/home').then(setHome, () => setHome('failed'));
  }, []);
  const signIn = home && home !== 'failed' ? home.demo_sign_in : null;

  return (
    <main className="grid min-h-full place-items-center px-4 py-10">
      <div className="w-full max-w-2xl">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Dellivery <span className="text-accent">NDR Rescue</span></h1>
        <p className="mt-4 text-lg">
          When a cash-on-delivery parcel cannot be delivered, this chat agent asks the customer what went wrong, in English, Hinglish, Hindi or
          Tamil. It agrees a new day, a better address, online payment or a return, and writes the result to the delivery system exactly once. The
          delivery desk can watch every chat and take over.
        </p>
        <nav aria-label="Project" className="mt-7 grid gap-2 sm:grid-cols-3">
          {(home === null || home === 'failed' || home.demo_page) && <a href="/demo" className={`${LINK} bg-accent text-white hover:bg-accent-deep`}>Try the chat</a>}
          <a href="/ops" className={`${LINK} border border-line bg-white hover:border-accent hover:text-accent`}>Open the console</a>
          <a href={GITHUB} className={`${LINK} border border-line bg-white hover:border-accent hover:text-accent`}>Code on GitHub</a>
        </nav>
        <section className="mt-7 rounded-xl border border-line bg-white p-5">
          <h2 className="text-base font-semibold">Demo sign-in for the console</h2>
          {signIn ? <dl className="mt-2"><Copyable label="Email" value={signIn.email} /><Copyable label="Password" value={signIn.password} /></dl>
            : <p role="status" className="mt-2 text-soft">{home === null ? 'Loading…' : home === 'failed' ? 'Could not load it. Reload the page to try again.' : 'Not set on this server.'}</p>}
          <p className="mt-2 text-soft">This account cannot see phone numbers or change settings.</p>
        </section>
        <p className="mt-5 font-semibold">All customers here are simulated.</p>
      </div>
    </main>
  );
}
