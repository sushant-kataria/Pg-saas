import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Loader2 } from 'lucide-react';
import ThemeToggle from '../components/ThemeToggle';
import BrandWordmark from '../components/BrandWordmark';
import DataNote from '../components/DataNote';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useAuth } from '../context/AuthContext';

const AdminLogin: React.FC = () => {
  const navigate = useNavigate();
  const { startAdminSignIn, session, user, role, loading, workosReady, signOut, isDemo } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async () => {
    setBusy(true);
    setError('');
    try {
      const clientId = import.meta.env.VITE_WORKOS_CLIENT_ID;
      if (!clientId) {
        throw new Error('Sign-in is not set up yet.');
      }
      await startAdminSignIn();
    } catch (err) {
      console.error('Owner sign-in failed:', err);
      setError(err instanceof Error ? err.message : 'Could not sign you in');
      setBusy(false);
    }
  };

  const isOwner = role === 'owner';

  React.useEffect(() => {
    if (!loading && (session || isDemo) && isOwner) navigate('/dashboard', { replace: true });
    if (!loading && session && role === 'none') navigate('/start', { replace: true });
  }, [loading, session, isDemo, isOwner, role, navigate]);

  if (!loading && (session || isDemo) && isOwner) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4 relative">
        <div className="absolute top-4 right-4">
          <ThemeToggle />
        </div>
        <div className="w-full max-w-md space-y-6 text-center">
          <BrandWordmark />
          <Card>
            <CardContent className="pt-6 space-y-4">
              <Loader2 className="size-6 animate-spin text-primary mx-auto" />
              <p className="text-sm font-medium">
                Signed in as <span className="font-semibold text-foreground">{user?.email || 'owner'}</span>
              </p>
              <p className="text-xs text-muted-foreground">Entering Owner Dashboard…</p>
              <Button className="w-full" onClick={() => navigate('/dashboard', { replace: true })}>
                Enter Dashboard Now
              </Button>
              <Button variant="ghost" size="sm" className="w-full text-xs text-muted-foreground" onClick={signOut}>
                Sign Out / Switch Account
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4 relative">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <BrandWordmark />
          <h1 className="mt-8 text-3xl font-bold tracking-tight">Run your PG from your phone</h1>
          <p className="mt-2 text-muted-foreground">Rooms, tenants, rent and invoices in one place.</p>
        </div>
        <Card>
          <CardContent className="pt-6 space-y-4">
            <ol className="space-y-3 text-sm">
              {['Sign in with your email', 'Tell us about your PG and its rent', 'Add your rooms and tenants'].map((t, i) => (
                <li key={t} className="flex items-center gap-3">
                  <span className="size-7 rounded-full bg-lavender text-lavender-foreground flex items-center justify-center font-semibold">{i + 1}</span>{t}
                </li>
              ))}
            </ol>
            <Button className="w-full h-12 text-base" onClick={handleSubmit} disabled={busy || !workosReady}>
              {(busy || !workosReady) && <Loader2 className="size-4 animate-spin" />}
              {workosReady ? 'Sign in or start your PG' : 'Starting…'}
            </Button>
            {error && (
              <Alert>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
        <DataNote />
        <Button variant="ghost" className="w-full" onClick={() => navigate('/login')}>
          <ArrowLeft className="size-4" />
          I'm a tenant
        </Button>
      </div>
    </div>
  );
};

export default AdminLogin;
