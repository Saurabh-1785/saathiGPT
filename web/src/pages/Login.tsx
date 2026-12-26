// Console sign-in (section 10.2). After it, the page that was asked for opens.
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Button, FIELD, FieldProblem, FormProblem } from '../components/ui.tsx';
import { type Me, opsApi } from '../ops-api.ts';

export function LoginPage({ onSignedIn }: { onSignedIn: (me: Me) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const signIn = useMutation({ mutationFn: () => opsApi.login(email, password), onSuccess: onSignedIn });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!signIn.isPending) signIn.mutate();
  }

  return (
    <main className="grid min-h-full place-items-center p-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl border border-line bg-white p-6">
        <p className="text-[13px] font-semibold text-accent">Dellivery NDR Rescue</p>
        <h1 className="mt-1 text-xl font-semibold">Sign in to the console</h1>
        <label className="mt-5 block font-semibold">
          Email
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className={`${FIELD} mt-1 font-normal`} />
          <FieldProblem error={signIn.error} field="email" />
        </label>
        <label className="mt-4 block font-semibold">
          Password
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className={`${FIELD} mt-1 font-normal`} />
          <FieldProblem error={signIn.error} field="password" />
        </label>
        {signIn.isError && (
          <div className="mt-4">
            <FormProblem error={signIn.error} fields={['email', 'password']} />
          </div>
        )}
        <Button type="submit" kind="main" disabled={signIn.isPending} className="mt-5 w-full">
          {signIn.isPending ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </main>
  );
}
