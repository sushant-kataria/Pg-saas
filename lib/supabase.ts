/** Both values come from .env.local or the host's settings. Nothing is built in. */
export const SUPABASE_URL: string = import.meta.env.VITE_SUPABASE_URL || '';
export const SUPABASE_ANON_KEY: string = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

export const isSupabaseConfigured = () => __DEMO__ || Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

if (!isSupabaseConfigured()) {
  console.error('Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY. See .env.example.');
}
