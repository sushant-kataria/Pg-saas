import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Loader2 } from 'lucide-react';
import BrandWordmark from '../components/BrandWordmark';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '../context/AuthContext';
import { DEMO_URL, SHOW_PRICE, SIGNUP_OPEN } from '../lib/site';
import { DATA_PROTECTION } from '../lib/dataProtection';
import { PLANS, rupees, YEARLY_SAVING } from '../supabase/functions/pg-api/plans';
import './home.css';

const FEATURES = [
  {
    image: '/home/rooms.webp', alt: 'Adding rooms 101 to 104, A-2 and Terrace in one go',
    title: 'Your room numbers, your way',
    text: 'Type 101 to 110, A-2 or Terrace, just as they are on your doors. Set the beds and rent for each room type once.',
  },
  {
    image: '/home/invoice.webp', alt: 'A rent invoice with the PG name, tenant, room and total', paper: true,
    title: 'Rent invoices and deposit receipts',
    text: "Make the month's invoices in one tap. Each has your PG's name, its own number and a PDF to share.",
  },
  {
    image: '/home/tenant.webp', alt: "A tenant's own screen with rent still to pay and deposit held",
    title: 'Tenants see their own rent',
    text: 'They check what is due and tell you when they have paid. It counts only after you approve it.',
  },
];

const STEPS = [
  ['Name your PG', 'Add its address, room types, rent and deposit.'],
  ['Add your rooms', 'Use your own numbers and floors.'],
  ['Add your tenants', 'Pick a room, a joining date and the deposit they paid.'],
];

const ALSO = ['WhatsApp rent reminders', 'KYC forms', 'part payments', 'expenses', 'complaints', 'vacant beds'];

/** The public homepage. `asked` opens it with the "Opening soon" note, for links to a sign-in screen that is not on yet. */
const Home: React.FC<{ asked?: boolean }> = ({ asked = false }) => {
  const navigate = useNavigate();
  const { startAdminSignIn, workosReady } = useAuth();
  const [soon, setSoon] = useState(asked);
  const [busy, setBusy] = useState<'in' | 'up' | ''>('');
  const [error, setError] = useState('');

  useEffect(() => { setSoon(asked); }, [asked]);

  const enter = async (mode: 'in' | 'up') => {
    if (!SIGNUP_OPEN) return setSoon(true);
    setBusy(mode);
    setError('');
    try {
      await startAdminSignIn(undefined, mode === 'up');
    } catch (e) {
      console.error('Sign-in did not open:', e);
      setError('Could not open sign-in. Check your connection and try again.');
      setBusy('');
    }
  };
  const tenant = () => (SIGNUP_OPEN ? navigate('/login') : setSoon(true));
  const closeSoon = (open: boolean) => {
    setSoon(open);
    if (!open && asked) navigate('/', { replace: true });
  };

  const signUp = (className = '') => (
    <Button className={`h-13 px-7 text-base ${className}`} disabled={!!busy || (SIGNUP_OPEN && !workosReady)} onClick={() => enter('up')}>
      {busy === 'up' && <Loader2 className="size-4 animate-spin" />}Start your PG
    </Button>
  );
  const demo = (
    <a className="home-demo" href={DEMO_URL}>Try the demo<ArrowRight className="size-4" aria-hidden /></a>
  );

  return (
    <div className="home">
      <header className="home-wrap home-head">
        <BrandWordmark className="h-10 sm:h-11" />
        <Button variant="outline" className="h-11 px-5" disabled={!!busy || (SIGNUP_OPEN && !workosReady)} onClick={() => enter('in')}>
          {busy === 'in' && <Loader2 className="size-4 animate-spin" />}Sign in
        </Button>
      </header>

      <main>
        <section className="home-wrap home-hero">
          <div>
            <h1>Know who still owes rent today</h1>
            <p className="home-lead">KirayePay is an app for PG owners. Rooms, tenants, rent and invoices stay together on your phone.</p>
            <div className="home-actions">{signUp()}{demo}</div>
            {error && <p role="alert" className="mt-4 text-destructive">{error}</p>}
          </div>
          <figure className="home-stage">
            <div className="home-phone"><img src="/home/today.webp" width={600} height={1029} alt="The owner's home screen, listing four tenants whose rent is due and the total to collect" /></div>
          </figure>
        </section>

        <section className="home-wrap home-features" aria-label="What it does">
          {FEATURES.map((f) => (
            <article key={f.title}>
              <div className={f.paper ? 'home-shot home-shot-paper' : 'home-shot'}><img src={f.image} alt={f.alt} loading="lazy" /></div>
              <h2>{f.title}</h2>
              <p>{f.text}</p>
            </article>
          ))}
          <p className="home-note">The names, rooms and amounts in these screens are made up.</p>
        </section>

        <section className="home-steps">
          <div className="home-wrap">
            <h2>Set up in three steps</h2>
            <ol>
              {STEPS.map(([title, text]) => <li key={title}><strong>{title}</strong><span>{text}</span></li>)}
            </ol>
            <p className="home-also"><strong>Also inside:</strong> {ALSO.join(', ')}.</p>
          </div>
        </section>

        <section className="home-wrap home-data">
          <h2>How your data is protected</h2>
          <dl>
            {DATA_PROTECTION.map(([title, text]) => <div key={title}><dt>{title}</dt><dd>{text}</dd></div>)}
          </dl>
        </section>

        {SHOW_PRICE && (
          <section className="home-wrap home-price">
            <h2>{rupees(PLANS.monthly.rupees)} a month, or {rupees(PLANS.yearly.rupees)} a year</h2>
            <p>For each PG, with every feature on this page. Paying yearly saves {rupees(YEARLY_SAVING)}.</p>
          </section>
        )}

        <section className="home-wrap home-end">
          <h2>See it with a sample PG first</h2>
          <p>The demo opens without a sign-in. Nothing you type there is kept.</p>
          <div className="home-actions">{signUp()}{demo}</div>
        </section>
      </main>

      <footer className="home-wrap home-foot">
        <span>KirayePay</span>
        <button type="button" onClick={tenant}>I'm a tenant</button>
      </footer>

      <Dialog open={soon && !SIGNUP_OPEN} onOpenChange={closeSoon}>
        <DialogContent className="rounded-3xl sm:max-w-md">
          <DialogTitle className="text-2xl">Opening soon</DialogTitle>
          <DialogDescription className="text-base">
            Sign-in isn't open yet. You can try every screen in the demo now, with made-up data.
          </DialogDescription>
          <Button asChild className="h-12 text-base"><a href={DEMO_URL}>Open the demo</a></Button>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Home;
