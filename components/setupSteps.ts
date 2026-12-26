import { useSupabase } from '../hooks/useSupabase';
import type { Invoice, Room, Tenant } from '../types';

export type StepKey = 'rooms' | 'tenants' | 'invoice';

/** Where a new owner has got to, worked out from what they have really added. */
export function useSetupSteps() {
  const { data: rooms, loading: a } = useSupabase<Room>('rooms');
  const { data: tenants, loading: b } = useSupabase<Tenant>('tenants');
  const { data: invoices, loading: c } = useSupabase<Invoice>('invoices');
  const done: Record<StepKey, boolean> = { rooms: rooms.length > 0, tenants: tenants.length > 0, invoice: invoices.length > 0 };
  const next = (['rooms', 'tenants', 'invoice'] as const).find((k) => !done[k]) || null;
  return { loading: a || b || c, done, next, rooms: rooms.length, tenants: tenants.length };
}
