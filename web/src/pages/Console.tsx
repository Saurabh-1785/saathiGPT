// The console: who is signed in, the layout of section 10.1, and the one thing that asks the server
// again by itself, /api/ops/version. It answers from memory, every 3 seconds, and stops while the tab is
// hidden. Everything else is loaded again only when the number changed, so Neon can sleep.
import { MutationCache, QueryCache, QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef } from 'react';
import { HttpError } from '../api.ts';
import { Ago, Empty, Failed, Loading } from '../components/ui.tsx';
import { type Alert, type Me, opsApi, type Version } from '../ops-api.ts';
import { linkTo, useAddress } from '../router.ts';
import { BrandsPage } from './Brands.tsx';
import { ConversationPage } from './Conversation.tsx';
import { ListPage } from './List.tsx';
import { LoginPage } from './Login.tsx';
import { MetricsPage } from './Metrics.tsx';
import { NotContactedPage } from './NotContacted.tsx';
import { StatusPage } from './Status.tsx';
import { ProblemsPage } from './TmsProblems.tsx';

const CHECK_EVERY_MS = 3000;
// Not reloaded when the version changes. The Brands page reloads the brands after a save.
const KEEP = new Set<unknown>(['me', 'version', 'brands']);

const MENU = [
  { label: 'Conversations', to: '/ops', open: (path: string) => path === '/ops' || path.startsWith('/ops/conversations/') },
  { label: 'Not contacted', to: '/ops/not-contacted', open: (path: string) => path === '/ops/not-contacted' },
  { label: 'TMS problems', to: '/ops/tms-problems', open: (path: string) => path === '/ops/tms-problems' },
  { label: 'Metrics', to: '/ops/metrics', open: (path: string) => path === '/ops/metrics' },
  { label: 'Brands', to: '/ops/brands', open: (path: string) => path === '/ops/brands' },
  { label: 'Status', to: '/ops/status', open: (path: string) => path === '/ops/status' },
];

const ALERT: Record<Alert, string> = {
  tms_key_rejected: 'The TMS refuses our key. No change can be sent until the key is fixed.',
  llm_credit: 'Sarvam is out of credit. The bot reads messages without it.',
  llm_failing: 'Sarvam is failing. The bot reads messages without it for now.',
  llm_cap: 'Today’s Sarvam budget is used up. The bot reads messages without it until midnight.',
  no_sync: 'No successful sync for 30 minutes. New failed deliveries may be missing here.',
};

// A 401 from any call means the 12 hours are over: back to the sign-in, at the same address.
const signedOut = (error: unknown) => {
  if (error instanceof HttpError && error.status === 401) client.setQueryData(['me'], null);
};
const client: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError: signedOut }),
  mutationCache: new MutationCache({ onError: signedOut }),
  defaultOptions: { queries: { staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false } },
});

export function Console() {
  return (
    <QueryClientProvider client={client}>
      <SignedIn />
    </QueryClientProvider>
  );
}

function SignedIn() {
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => opsApi.me().catch((e: unknown) => {
      if (e instanceof HttpError && e.status === 401) return null;
      throw e;
    }),
  });
  if (me.isPending) return <Loading what="the console" />;
  if (me.isError) return <Failed what="the console" error={me.error} onRetry={() => void me.refetch()} />;
  if (!me.data) return <LoginPage onSignedIn={(user) => client.setQueryData(['me'], user)} />;
  return <Shell me={me.data} />;
}

function useVersion() {
  const queries = useQueryClient();
  // react-query does not run the interval while the tab is hidden, and asks at once when it is seen again.
  const version = useQuery({
    queryKey: ['version'], queryFn: opsApi.version, staleTime: 0, refetchInterval: CHECK_EVERY_MS, refetchIntervalInBackground: false, refetchOnWindowFocus: 'always',
  });
  const number = version.data?.version;
  const seen = useRef(number);
  useEffect(() => {
    if (seen.current !== undefined && seen.current !== number) void queries.invalidateQueries({ predicate: (q) => !KEEP.has(q.queryKey[0]) });
    seen.current = number;
  }, [number, queries]);
  return version;
}

function SyncStatus({ sync }: { sync: Version['sync'] }) {
  if (sync.last_success_at) return <span>Synced <Ago at={sync.last_success_at} /></span>;
  return <span>{sync.on ? 'First sync is starting' : 'Sync is off'}</span>;
}

function Shell({ me }: { me: Me }) {
  const { path, params } = useAddress();
  const version = useVersion();

  // Always leaves: with no answer from the server the cookie stays, but nothing is shown any more.
  const signOut = () => void opsApi.logout().catch(() => {}).then(() => {
    client.setQueryData(['me'], null);
    client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
  });
  const menu = (
    <nav aria-label="Console" className="space-y-1">
      {MENU.map((m) => (
        <a key={m.to} {...linkTo(m.to)} aria-current={m.open(path) ? 'page' : undefined} className={`flex min-h-10 items-center rounded-lg px-3 font-semibold ${m.open(path) ? 'bg-accent-soft text-accent' : 'hover:bg-paper'}`}>
          {m.label}
        </a>
      ))}
      {me.role === 'agent' && <p className="px-3 pt-3 text-[13px] whitespace-normal text-soft">The demo account cannot see phone numbers or change settings.</p>}
    </nav>
  );
  const v = version.data;
  const id = /^\/ops\/conversations\/([^/]+)$/.exec(path)?.[1];

  let page: ReactNode;
  // The data is asked for after the first version, so no change between the two can be missed.
  if (!v) page = version.isError ? <Failed what="the console" error={version.error} onRetry={() => void version.refetch()} /> : <Loading what="the page" />;
  else if (id) page = <ConversationPage key={id} id={id} me={me} />;
  else if (path === '/ops' || path === '/ops/') page = <ListPage params={params} needsPerson={v.needs_human} />;
  else if (path === '/ops/tms-problems') page = <ProblemsPage params={params} />;
  else if (path === '/ops/metrics') page = <MetricsPage params={params} />;
  else if (path === '/ops/not-contacted') page = <NotContactedPage params={params} />;
  else if (path === '/ops/brands') page = <BrandsPage isAdmin={me.role === 'admin'} />;
  else if (path === '/ops/status') page = <StatusPage isAdmin={me.role === 'admin'} />;
  else page = <Empty title="There is no such page"><a {...linkTo('/ops')} className="font-semibold text-accent underline">Open the conversations</a></Empty>;

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex min-h-13 shrink-0 items-center gap-2 border-b border-line bg-white px-3 whitespace-nowrap lg:gap-4 lg:px-4">
        <a {...linkTo('/ops')} className="font-semibold">Dellivery <span className="text-accent">NDR</span></a>
        {v && (
          <a {...linkTo('/ops')} className={`rounded-md px-2 py-0.5 font-semibold ${v.needs_human ? 'bg-red-soft text-red' : 'text-soft'}`}>
            {v.needs_human ? `${v.needs_human} need${v.needs_human === 1 ? 's' : ''} a person` : 'Nobody is waiting'}
          </a>
        )}
        <div className="ml-auto hidden items-center gap-4 text-soft lg:flex">
          {v && <SyncStatus sync={v.sync} />}
          <span className="font-semibold text-ink">{me.name}</span>
          <button type="button" onClick={signOut} className="min-h-9 font-semibold hover:text-accent">Sign out</button>
        </div>
        <details className="group relative ml-auto lg:hidden">
          <summary className="flex min-h-10 list-none items-center rounded-lg border border-line px-3 font-semibold [&::-webkit-details-marker]:hidden">Menu</summary>
          <div className="absolute right-0 z-20 mt-1 w-60 rounded-xl border border-line bg-white p-2 shadow-lg" onClick={(e) => e.currentTarget.parentElement!.removeAttribute('open')}>
            {menu}
            <div className="mt-2 space-y-1 border-t border-line px-3 pt-2 text-soft">
              {v && <p><SyncStatus sync={v.sync} /></p>}
              <p className="font-semibold text-ink">{me.name}</p>
              <button type="button" onClick={signOut} className="min-h-10 font-semibold">Sign out</button>
            </div>
          </div>
        </details>
      </header>
      {v?.alerts.map((a) => <p key={a} role="alert" className="shrink-0 bg-red px-4 py-2 font-semibold text-white">{ALERT[a]}</p>)}
      {v && version.isError && <p role="alert" className="shrink-0 bg-ink px-4 py-2 font-semibold text-white">No answer from the server. This page may be out of date. Trying again…</p>}
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-40 shrink-0 border-r border-line bg-white p-2 lg:block">{menu}</aside>
        <main className="min-h-0 min-w-0 flex-1 overflow-auto">{page}</main>
      </div>
    </div>
  );
}
