/** Stands in for WorkOS in the demo build: a start screen instead of a sign-in, and the notice bar. */
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import BrandWordmark from '../components/BrandWordmark';
import './demo.css';

const KEY = 'kirayepay_demo_email';
const NEW_OWNER = 'you@new-pg.example';

// The app saves small things in localStorage. Here they go with the tab, like everything else.
try { Object.defineProperty(window, 'localStorage', { value: window.sessionStorage, configurable: true }); } catch { /* leave it */ }

const Auth = createContext<any>(null);
export const useAuth = () => useContext(Auth);

export const AuthKitProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [email, setEmail] = useState<string | null>(() => sessionStorage.getItem(KEY));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const enter = (next: string) => {
    sessionStorage.setItem(KEY, next);
    window.location.hash = '#/';
    setEmail(next);
  };
  const open = async (who: 'new' | 'owner' | 'tenant') => {
    setBusy(who);
    setError('');
    try {
      if (who === 'new') return enter(NEW_OWNER);
      const seed = await import('./seed');
      if (!sessionStorage.getItem('kirayepay_demo_filled')) {
        await seed.fillSamplePg();
        sessionStorage.setItem('kirayepay_demo_filled', '1');
      }
      enter(who === 'owner' ? seed.SAMPLE_OWNER : seed.SAMPLE_TENANT);
    } catch (e) {
      console.error(e);
      sessionStorage.clear();
      setError('The demo could not open. Refresh the page and try again.');
    } finally {
      setBusy('');
    }
  };
  const startAgain = () => {
    sessionStorage.clear();
    window.location.href = window.location.pathname;
  };
  const leave = async () => {
    sessionStorage.removeItem(KEY);
    setEmail(null);
  };

  const value = useMemo(() => ({
    user: email ? { id: `demo_${email}`, email, emailVerified: true } : null,
    isLoading: false,
    getAccessToken: async () => email,
    getSignInUrl: async () => '',
    getSignUpUrl: async () => '',
    signIn: leave,
    signUp: leave,
    signOut: leave,
  }), [email]);

  useEffect(() => { document.title = 'KirayePay demo'; }, []);

  const choices = [
    { who: 'new' as const, title: 'Set up my own PG', text: 'Name your PG, type your room numbers, add tenants and make an invoice.' },
    { who: 'owner' as const, title: 'Open a filled sample PG', text: 'See the owner screens with seven made-up tenants.' },
    { who: 'tenant' as const, title: 'See it as a tenant', text: "Open a made-up tenant's rent, payments and invoices." },
  ];

  return (
    <Auth.Provider value={value}>
      <div className="demo-bar">
        <span>Demo with made-up data. Nothing you type is kept.</span>
        {email && <button type="button" onClick={startAgain}>Start again</button>}
      </div>
      {email ? children : (
        <main className="min-h-dvh bg-background text-foreground px-5 py-8">
          <div className="max-w-md mx-auto">
            <BrandWordmark />
            <h1 className="mt-10 text-3xl font-bold tracking-tight">Try KirayePay</h1>
            <p className="mt-3 text-muted-foreground">
              There is no sign-in here. Please don't enter a real tenant's details. Everything stays in this tab and is gone when you close it.
            </p>
            <div className="mt-6 space-y-3">
              {choices.map((c) => (
                <button key={c.who} type="button" disabled={!!busy} onClick={() => open(c.who)}
                  className="paper w-full text-left flex items-center gap-4">
                  <span className="flex-1">
                    <span className="block text-lg font-semibold">{c.title}</span>
                    <span className="mt-1 block text-sm text-muted-foreground">{c.text}</span>
                  </span>
                  {busy === c.who ? <Loader2 className="size-5 animate-spin" /> : <ArrowRight className="size-5" />}
                </button>
              ))}
            </div>
            {error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}
          </div>
        </main>
      )}
    </Auth.Provider>
  );
};
