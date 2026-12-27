import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { openCheckout, PlanOrder } from '../lib/checkout';
import { PlanId, PLANS, rupees, TAX_NOTE, YEARLY_SAVING } from '../supabase/functions/pg-api/plans';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A new owner picks a plan and pays. The PG form opens once the server has confirmed the payment. */
const PayForPlan: React.FC = () => {
  const { refreshAccount } = useAuth();
  const [plan, setPlan] = useState<PlanId>('monthly');
  const [busy, setBusy] = useState<'' | 'opening' | 'checking'>('');
  const [note, setNote] = useState('');
  const here = useRef(true);

  const confirmed = async (tries: number) => {
    for (let i = 0; i < tries && here.current; i++) {
      if (i) await wait(3000);
      const { paidPlan } = await apiRequest<{ paidPlan: string | null }>('/billing/check', { method: 'POST' });
      if (paidPlan) { await refreshAccount(); return true; }
    }
    return false;
  };

  // They may have paid in their UPI app and come back to a fresh page.
  useEffect(() => {
    here.current = true;
    confirmed(1).catch(() => undefined);
    return () => { here.current = false; };
  }, []);

  const run = async (work: () => Promise<void>) => {
    setNote('');
    try { await work(); } catch (e) { setNote(e instanceof Error ? e.message : 'Something went wrong. Try again.'); }
    if (here.current) setBusy('');
  };
  const pay = () => run(async () => {
    setBusy('opening');
    const order = await apiRequest<PlanOrder>('/billing/order', { method: 'POST', body: JSON.stringify({ plan }) });
    const finished = await openCheckout(order);
    setBusy('checking');
    if (await confirmed(finished ? 20 : 1)) return;
    setNote(finished
      ? "Your payment isn't confirmed yet. Don't pay again. Wait a minute, then press Check my payment."
      : 'The payment window was closed before a payment went through.');
  });
  const check = () => run(async () => {
    setBusy('checking');
    if (!(await confirmed(1))) setNote('No payment has reached us yet. If money left your account, wait a few minutes and check again.');
  });

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Choose your plan</h1>
        <p className="mt-2 text-muted-foreground">Pay by UPI, then set up your PG. Both plans have every feature, for one PG.</p>
      </div>
      <fieldset className="space-y-3" disabled={!!busy}>
        <legend className="sr-only">Plan</legend>
        {(Object.keys(PLANS) as PlanId[]).map((id) => (
          <label key={id} className={`paper flex items-center gap-4 cursor-pointer ${plan === id ? 'ring-2 ring-primary' : ''}`}>
            <input type="radio" name="plan" className="size-5 accent-primary" checked={plan === id} onChange={() => setPlan(id)} />
            <span className="flex-1">
              <span className="block text-lg font-semibold">{PLANS[id].name}</span>
              {id === 'yearly' && <span className="block text-sm text-muted-foreground">Saves {rupees(YEARLY_SAVING)} over 12 monthly payments</span>}
            </span>
            <span className="text-right"><strong className="text-xl">{rupees(PLANS[id].rupees)}</strong>
              <span className="block text-sm text-muted-foreground">a {PLANS[id].per}</span></span>
          </label>
        ))}
      </fieldset>
      {TAX_NOTE && <p className="text-sm text-muted-foreground">{TAX_NOTE}</p>}
      {note && <p role="alert" className="text-sm">{note}</p>}
      <Button className="w-full h-12 text-base" disabled={!!busy} onClick={pay}>
        {busy && <Loader2 className="size-4 animate-spin" />}
        {busy === 'checking' ? 'Checking your payment…' : `Pay ${rupees(PLANS[plan].rupees)}`}
      </Button>
      <Button variant="ghost" className="w-full" disabled={!!busy} onClick={check}>Check my payment</Button>
    </div>
  );
};

export default PayForPlan;
