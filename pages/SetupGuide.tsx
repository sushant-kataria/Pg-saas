import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageSkeleton } from '@/components/ui/skeleton';
import AddRoomModal from '../components/AddRoomModal';
import AddTenantModal from '../components/AddTenantModal';
import { StepKey, useSetupSteps } from '../components/setupSteps';

const Example: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div aria-hidden="true" className="rounded-2xl bg-secondary p-3 space-y-2 text-sm">{children}</div>
);
const Row: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="flex justify-between gap-3 rounded-lg bg-card border border-border px-3 py-2"><span className="text-muted-foreground">{label}</span><b>{value}</b></div>
);

/** The tutorial. Each step teaches one job and opens the real screen for it. */
const SetupGuide: React.FC = () => {
  const navigate = useNavigate();
  const { loading, done, next, rooms, tenants } = useSetupSteps();
  const [open, setOpen] = useState<StepKey | null>(null);
  const [adding, setAdding] = useState<'rooms' | 'tenants' | null>(null);
  useEffect(() => { if (!loading) setOpen(next); }, [loading, next]);

  if (loading) return <PageSkeleton cards={1} rows={3} />;

  const steps: Array<{ key: StepKey; title: string; note: string; how: string[]; example: React.ReactNode; actions: React.ReactNode }> = [
    {
      key: 'rooms', title: 'Add your rooms', note: `${rooms} ${rooms === 1 ? 'room' : 'rooms'} added`,
      how: [
        'Type the numbers or names on your doors, in any style.',
        'Pick the room type. It sets the beds and the rent.',
        'Repeat for each room type or floor.',
      ],
      example: (
        <Example>
          <Row label="You type" value="101 to 103, A-2, Terrace" />
          <div className="flex flex-wrap gap-1.5">{['101', '102', '103', 'A-2', 'Terrace'].map((r) => <span key={r} className="rounded-lg bg-card border border-border px-2 py-1 text-xs font-medium">{r}</span>)}</div>
        </Example>
      ),
      actions: <Button className="w-full h-12 text-base" onClick={() => setAdding('rooms')}>{done.rooms ? 'Add more rooms' : 'Add my rooms'}</Button>,
    },
    {
      key: 'tenants', title: 'Add your tenants', note: `${tenants} ${tenants === 1 ? 'tenant' : 'tenants'} added`,
      how: [
        'Enter their name, mobile number and room.',
        'Set the date they joined. Their rent is counted from there.',
        'Add the security deposit you received, or 0.',
      ],
      example: <Example><Row label="Room" value="A-2" /><Row label="Joined" value="5 December" /><Row label="Deposit" value="₹5,000 by UPI" /></Example>,
      actions: (
        <div className="space-y-2">
          <Button className="w-full h-12 text-base" disabled={!done.rooms} onClick={() => setAdding('tenants')}>{done.tenants ? 'Add another tenant' : 'Add my first tenant'}</Button>
          {done.rooms
            ? <Button variant="outline" className="w-full h-12" onClick={() => navigate('/applications')}>Or send them a form to fill in</Button>
            : <p className="text-sm text-muted-foreground text-center">Add a room first.</p>}
        </div>
      ),
    },
    {
      key: 'invoice', title: 'Make your first invoice', note: 'Done',
      how: [
        'Choose the month and tap Make invoices.',
        'Every tenant charged rent that month gets one.',
        'Open one to check it or download the PDF. Tenants see theirs under Payments.',
      ],
      example: <Example><Row label="R/26-27/0001" value="₹6,000" /></Example>,
      actions: <Button className="w-full h-12 text-base" disabled={!done.tenants} onClick={() => navigate('/invoices')}>Go to Invoices</Button>,
    },
  ];
  const finished = steps.filter((s) => done[s.key]).length;

  return (
    <div className="max-w-xl mx-auto space-y-5">
      <div>
        <h1>{finished === steps.length ? 'Your PG is set up' : 'Set up your PG'}</h1>
        <p className="text-sm text-muted-foreground mt-1">{finished} of {steps.length} steps done. You can come back to this any time from the menu.</p>
        <div className="mt-3 grid grid-cols-3 gap-1.5" aria-hidden="true">
          {steps.map((s) => <span key={s.key} className={`h-1.5 rounded-full ${done[s.key] ? 'bg-primary' : 'bg-border'}`} />)}
        </div>
      </div>
      {steps.map((s, i) => (
        <section key={s.key} className="paper">
          <button type="button" className="w-full flex items-center gap-3 text-left" aria-expanded={open === s.key} onClick={() => setOpen(open === s.key ? null : s.key)}>
            <span className={`size-8 rounded-full flex items-center justify-center text-sm font-semibold shrink-0 ${done[s.key] ? 'bg-primary text-primary-foreground' : 'border border-border'}`}>
              {done[s.key] ? <Check className="size-4" aria-label="Done" /> : i + 1}
            </span>
            <span className="flex-1"><b className="block">{s.title}</b>{done[s.key] && <small className="text-muted-foreground">{s.note}</small>}</span>
            <ChevronDown className={`size-4 text-muted-foreground ${open === s.key ? 'rotate-180' : ''}`} />
          </button>
          {open === s.key && (
            <div className="mt-4 space-y-4">
              <ol className="space-y-2 text-sm list-decimal pl-5">{s.how.map((h) => <li key={h}>{h}</li>)}</ol>
              <div><p className="text-xs text-muted-foreground mb-1.5">Example</p>{s.example}</div>
              {s.actions}
            </div>
          )}
        </section>
      ))}
      <Button variant="outline" className="w-full h-12" onClick={() => navigate('/dashboard')}>{finished === steps.length ? 'Go to my dashboard' : 'Finish this later'}</Button>
      <AddRoomModal isOpen={adding === 'rooms'} onClose={() => setAdding(null)} />
      <AddTenantModal isOpen={adding === 'tenants'} onClose={() => setAdding(null)} />
    </div>
  );
};

export default SetupGuide;
