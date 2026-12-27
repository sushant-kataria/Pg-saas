import React, { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import BrandWordmark from '../components/BrandWordmark';
import DataNote from '../components/DataNote';
import PayForPlan from '../components/PayForPlan';
import { ChargesDraft, ChargesFields, RoomTypeDraft, RoomTypesEditor, typesFrom } from '../components/PgSetupFields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { mobileKey } from '../supabase/functions/pg-api/kyc';
import { parseRoomTypes } from '../supabase/functions/pg-api/rent-rules';

const STEPS = ['Your PG', 'Room types and rent', 'Deposit and due date'];

/** A signed-in person with no PG yet creates theirs here. */
const StartPg: React.FC = () => {
  const { user, role, billing, signOut, refreshAccount } = useAuth();
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pg, setPg] = useState({ pgName: '', address: '', managerName: '', managerPhone: '' });
  const [types, setTypes] = useState<RoomTypeDraft[]>([
    { name: 'Single', beds: '1', bedRent: '', wholeRent: '' },
    { name: 'Double', beds: '2', bedRent: '', wholeRent: '' },
  ]);
  const [charges, setCharges] = useState<ChargesDraft>({ deposit: '0', geyser: '0', dueRule: 'joining' });

  // Also what happens the moment their PG is created.
  if (role !== 'none') return <Navigate to={role === 'owner' ? '/setup' : '/'} replace />;

  const next = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError('');
    try {
      if (step === 0) {
        if (!mobileKey(pg.managerPhone)) throw new Error('Enter a 10-digit Indian mobile number.');
      }
      if (step === 1) parseRoomTypes(typesFrom(types));
      if (step < STEPS.length - 1) {
        setStep(step + 1);
        window.scrollTo(0, 0);
        return;
      }
      setBusy(true);
      await apiRequest('/signup', {
        method: 'POST',
        body: JSON.stringify({
          ...pg,
          room_types: typesFrom(types),
          geyser_charge: Number(charges.geyser) || 0,
          default_deposit: Number(charges.deposit) || 0,
          rent_due_rule: charges.dueRule,
        }),
      });
      await refreshAccount();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create your PG. Please try again.');
      setBusy(false);
    }
  };

  const text = (key: keyof typeof pg) => ({
    value: pg[key],
    onChange: (e: React.ChangeEvent<any>) => setPg({ ...pg, [key]: e.target.value }),
  });

  const signedInAs = (
    <p className="text-sm text-muted-foreground">
      Signed in as {user?.email}. If you live in a PG, ask the owner to add this email to your record.{' '}
      <button type="button" className="underline" onClick={signOut}>Sign out</button>
    </p>
  );

  if (billing && !billing.paidPlan) {
    return (
      <main className="min-h-dvh bg-background text-foreground px-5 py-6">
        <div className="max-w-md mx-auto space-y-6"><BrandWordmark /><PayForPlan /><DataNote />{signedInAs}</div>
      </main>
    );
  }

  return (
    <main className="min-h-dvh bg-background text-foreground px-5 py-6">
      <div className="max-w-md mx-auto space-y-6">
        <BrandWordmark />
        <div>
          <p className="text-sm text-muted-foreground">Step {step + 1} of {STEPS.length}</p>
          <div className="mt-2 grid grid-cols-3 gap-1.5" aria-hidden="true">
            {STEPS.map((s, i) => <span key={s} className={`h-1.5 rounded-full ${i <= step ? 'bg-primary' : 'bg-border'}`} />)}
          </div>
          <h1 className="mt-4 text-3xl font-bold tracking-tight">{STEPS[step]}</h1>
          <p className="mt-2 text-muted-foreground">
            {step === 0 ? 'This name and address go on your invoices.'
              : step === 1 ? 'Name them the way you do. You add the actual rooms after this.'
              : 'You can change all of this later in Settings.'}
          </p>
        </div>
        <form onSubmit={next} className="space-y-5">
          {step === 0 && (
            <div className="paper space-y-4">
              <div className="space-y-2"><Label htmlFor="pg-name">PG name</Label>
                <Input id="pg-name" required maxLength={80} className="h-12" placeholder="As your tenants know it" {...text('pgName')} /></div>
              <div className="space-y-2"><Label htmlFor="pg-address">Address</Label>
                <Textarea id="pg-address" required rows={3} maxLength={300} {...text('address')} /></div>
              <div className="space-y-2"><Label htmlFor="pg-manager">Your name</Label>
                <Input id="pg-manager" required maxLength={80} autoComplete="name" className="h-12" {...text('managerName')} /></div>
              <div className="space-y-2"><Label htmlFor="pg-phone">Mobile number</Label>
                <Input id="pg-phone" required type="tel" inputMode="tel" maxLength={20} autoComplete="tel" className="h-12" {...text('managerPhone')} /></div>
            </div>
          )}
          {step === 1 && <RoomTypesEditor value={types} onChange={setTypes} />}
          {step === 2 && <div className="paper"><ChargesFields value={charges} onChange={setCharges} /></div>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex gap-2">
            {step > 0 && <Button type="button" variant="outline" className="h-12 px-6" onClick={() => { setError(''); setStep(step - 1); }}>Back</Button>}
            <Button type="submit" className="h-12 flex-1 text-base" disabled={busy}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              {step === STEPS.length - 1 ? 'Create my PG' : 'Continue'}
            </Button>
          </div>
        </form>
        <DataNote />
        {signedInAs}
      </div>
    </main>
  );
};

export default StartPg;
