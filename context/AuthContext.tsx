import React, { createContext, useContext, useEffect, useState } from 'react';
import { useAuth as useWorkOSAuth } from '@workos-inc/authkit-react';
import { acceptInvitationWithSession } from '../lib/invitations';
import { apiRequest, setAccessTokenGetter } from '../lib/api';
import { clearSavedTables } from '../lib/tableCache';
import { setPgName } from '../lib/brand';
import { clearRentRates } from '../lib/rent';

interface User {
  id: string;
  email?: string;
}

interface Session {
  user: User;
}

/** caretaker = view-only staff login; the server decides who gets it. */
/** none = signed in, but not part of any PG yet, so they can start their own. */
export type UserRole = 'owner' | 'tenant' | 'caretaker' | 'none';

export interface PgInfo {
  id: string;
  name: string;
  publicCode: string;
  planStatus: string;
  paidUntil: string | null;
}

/** Set only while new owners have to pay before they create a PG. */
export interface SignupBilling { paidPlan: string | null }

const isRole = (r: unknown): r is UserRole => r === 'owner' || r === 'tenant' || r === 'caretaker' || r === 'none';

interface AuthContextType {
  session: Session | null;
  user: User | null;
  role: UserRole;
  /** The PG this person belongs to, once the server has said. */
  pg: PgInfo | null;
  /** Null when no payment is needed. */
  billing: SignupBilling | null;
  /** Ask the server again who this person is, after they create a PG. */
  refreshAccount: () => Promise<void>;
  loading: boolean;
  isDemo: boolean;
  signIn: (email?: string) => Promise<{ error: any }>;
  startAdminSignIn: (email?: string, newAccount?: boolean) => Promise<void>;
  workosReady: boolean;
  signOut: () => Promise<void>;
  loginAsDemo: (demoRole: UserRole) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const bootstrapDevDemo = (): void => {
  if (
    typeof window === 'undefined' ||
    !import.meta.env.DEV ||
    !['localhost', '127.0.0.1'].includes(window.location.hostname)
  ) {
    return;
  }
  const params = new URLSearchParams(window.location.search);
  const demoParam = params.get('demo');
  if (demoParam === 'owner' || demoParam === 'tenant') {
    localStorage.setItem('pg_demo_mode', 'true');
    localStorage.setItem('pg_user_role', demoParam);
    localStorage.setItem(
      'pg_user_email',
      demoParam === 'owner' ? 'demo.owner@example.com' : 'demo.tenant@example.com'
    );
    if (demoParam === 'tenant') {
      localStorage.setItem('pg_tenant_name', 'Demo Tenant');
    }
  } else if (demoParam === 'off') {
    localStorage.removeItem('pg_demo_mode');
    localStorage.removeItem('pg_user_role');
    localStorage.removeItem('pg_user_email');
    localStorage.removeItem('pg_tenant_name');
  }
};

bootstrapDevDemo();

const isDemoMode = (): boolean => {
  bootstrapDevDemo();
  const demoFlag = localStorage.getItem('pg_demo_mode');
  const demoEmail = localStorage.getItem('pg_user_email');
  return (
    demoFlag === 'true' ||
    demoEmail === 'demo.owner@example.com' ||
    demoEmail === 'demo.tenant@example.com'
  );
};

function asUser(id: string, email: string): User {
  return { id, email };
}

function asSession(id: string, email: string): Session {
  return { user: asUser(id, email) };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const workos = useWorkOSAuth();
  const [role, setRole] = useState<UserRole>(() => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('pg_user_role') as UserRole;
      if (isRole(stored)) return stored;
    }
    return 'tenant';
  });
  const [isDemo, setIsDemo] = useState(() => isDemoMode());
  const [ready, setReady] = useState(false);
  const [pg, setPg] = useState<PgInfo | null>(null);
  const [billing, setBilling] = useState<SignupBilling | null>(null);

  const forget = () => {
    clearSavedTables();
    clearRentRates();
    setPgName(null);
    setPg(null);
    setBilling(null);
  };

  const readAccount = async () => {
    const me = await apiRequest<{ role: UserRole; tenant: any; pg: PgInfo | null; billing?: SignupBilling | null }>('/me');
    setPgName(me?.pg?.name);
    setPg(me?.pg || null);
    setBilling(me?.billing || null);
    return me;
  };

  useEffect(() => {
    localStorage.removeItem('pg_local_auth');
  }, []);

  useEffect(() => {
    setAccessTokenGetter(async () => {
      if (!workos.user) return null;
      return await workos.getAccessToken();
    });
    return () => setAccessTokenGetter(null);
  }, [workos]);

  const storedEmail =
    typeof window !== 'undefined' ? localStorage.getItem('pg_user_email') : null;
  const activeEmail =
    workos.user?.email || (isDemo ? storedEmail || 'demo.owner@example.com' : null);
  const activeId = workos.user?.id || (isDemo ? 'demo' : null);

  const session = activeEmail && activeId ? asSession(activeId, activeEmail) : null;
  const user = activeEmail && activeId ? asUser(activeId, activeEmail) : null;

  useEffect(() => {
    let cancelled = false;

    const sync = async () => {
      if (workos.isLoading) {
        window.setTimeout(() => {
          if (!cancelled) {
            setReady(true);
          }
        }, 1500);
        return;
      }

      if (isDemoMode() && !workos.user) {
        const demoRole =
          (localStorage.getItem('pg_user_role') as UserRole) || 'owner';
        if (!cancelled) {
          setIsDemo(true);
          setRole(demoRole);
          setReady(true);
        }
        return;
      }

      const currentUserEmail = workos.user?.email?.toLowerCase();

      if (!workos.user || !currentUserEmail) {
        forget();
        localStorage.removeItem('pg_user_email');
        localStorage.removeItem('pg_user_role');
        localStorage.removeItem('pg_tenant_name');
        if (!cancelled) {
          setIsDemo(false);
          setRole('tenant');
          setReady(true);
        }
        return;
      }

      try {
        const email = currentUserEmail;
        const previousEmail = (localStorage.getItem('pg_user_email') || '').toLowerCase();
        const knownRole = localStorage.getItem('pg_user_role');
        if (previousEmail && previousEmail !== email) forget();
        localStorage.setItem('pg_user_email', email);

        // Same owner or caretaker as last time: open straight away with the saved
        // role (and the data saved on the phone) and check with the server in the
        // background. The server still checks every request, so this only skips a wait.
        if (previousEmail === email && (knownRole === 'owner' || knownRole === 'caretaker') && !cancelled) {
          setRole(knownRole);
          setIsDemo(false);
          setReady(true);
        }

        const pendingInviteToken = sessionStorage.getItem('pg_pending_invite_token');
        if (pendingInviteToken) {
          try {
            await acceptInvitationWithSession(pendingInviteToken);
          } catch (invErr) {
            console.warn('[AUTH_SYNC] Pending invite activation failed:', invErr);
          } finally {
            sessionStorage.removeItem('pg_pending_invite_token');
          }
        }

        // Used only if /me can't be reached. The server still checks every request.
        let nextRole: UserRole =
          previousEmail === email && (knownRole === 'owner' || knownRole === 'caretaker') ? knownRole : 'tenant';
        let serverTenant: any = null;

        try {
          const me = await readAccount();
          if (isRole(me?.role)) nextRole = me.role;
          serverTenant = me?.tenant || null;
        } catch (meErr) {
          console.warn('[AUTH_SYNC] /me check fallback:', meErr);
        }

        // /me links existing KYC records. A login alone must never submit an application.
        sessionStorage.removeItem('pg_auth_intent');
        localStorage.setItem('pg_user_role', nextRole);
        if (serverTenant?.name) {
          localStorage.setItem('pg_tenant_name', serverTenant.name);
        } else {
          localStorage.removeItem('pg_tenant_name');
        }
        if (!cancelled) setRole(nextRole);
      } catch (err) {
        console.error('[AUTH_SYNC] WorkOS session sync failed:', err);
        const storedRole = localStorage.getItem('pg_user_role');
        const fallbackRole: UserRole =
          storedRole === 'owner' || storedRole === 'caretaker' ? storedRole : 'tenant';
        if (!cancelled) setRole(fallbackRole);
      } finally {
        if (!cancelled) {
          setIsDemo(false);
          setReady(true);
        }
      }
    };

    sync();
    return () => {
      cancelled = true;
    };
  }, [workos.isLoading, workos.user?.id, workos.user?.email]);

  const signIn = async (email?: string) => {
    try {
      sessionStorage.setItem('pg_auth_intent', 'tenant');
      await workos.signIn({
        loginHint: email,
        state: { intent: 'tenant' },
      });
      return { error: null };
    } catch (error) {
      return { error };
    }
  };

  const startAdminSignIn = async (hintEmail?: string, newAccount = false) => {
    sessionStorage.setItem('pg_auth_intent', 'admin');
    try {
      const url = await (newAccount ? workos.getSignUpUrl : workos.getSignInUrl)({
        state: { intent: 'admin' },
        ...(hintEmail ? { loginHint: hintEmail.trim() } : {}),
      });
      if (url && url.length > 5) {
        window.location.assign(url);
        return;
      }
    } catch (urlErr) {
      console.warn('[AUTH_SIGN_IN] getSignInUrl failed, trying workos.signIn:', urlErr);
    }

    await (newAccount ? workos.signUp : workos.signIn)({
      state: { intent: 'admin' },
      ...(hintEmail ? { loginHint: hintEmail.trim() } : {}),
    });
  };

  const refreshAccount = async () => {
    const me = await readAccount();
    if (!isRole(me?.role)) return;
    localStorage.setItem('pg_user_role', me.role);
    setRole(me.role);
  };

  const signOut = async () => {
    forget();
    localStorage.removeItem('pg_user_email');
    localStorage.removeItem('pg_user_role');
    localStorage.removeItem('pg_tenant_name');
    localStorage.removeItem('pg_demo_mode');
    localStorage.removeItem('pg_local_auth');
    localStorage.removeItem('pg_application_status');
    sessionStorage.removeItem('pg_auth_intent');
    setIsDemo(false);
    setRole('tenant');
    try {
      await workos.signOut({ returnTo: `${window.location.origin}/#/` });
    } catch {
      window.location.hash = '#/login';
    }
    window.setTimeout(() => {
      if (
        !window.location.hash.includes('/login') &&
        !window.location.hash.includes('/admin')
      ) {
        window.location.hash = '#/login';
      }
    }, 400);
  };

  const loginAsDemo = async (demoRole: UserRole) => {
    localStorage.clear();
    sessionStorage.clear();
    if (demoRole === 'owner') {
      localStorage.setItem('pg_user_email', 'demo.owner@example.com');
    } else {
      localStorage.setItem('pg_user_email', 'demo.tenant@example.com');
      localStorage.setItem('pg_tenant_name', 'Demo Tenant');
    }
    localStorage.setItem('pg_user_role', demoRole);
    localStorage.setItem('pg_demo_mode', 'true');
    setIsDemo(true);
    setRole(demoRole);
  };

  const value: AuthContextType = {
    session,
    user,
    role,
    pg,
    billing,
    refreshAccount,
    loading: !ready,
    isDemo,
    signIn,
    startAdminSignIn,
    workosReady: !workos.isLoading,
    signOut,
    loginAsDemo,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
