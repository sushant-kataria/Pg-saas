// Read by the server as it loads, so this file is imported before it.
const settings: Record<string, string> = {
  WORKOS_CLIENT_ID: 'demo', SUPABASE_URL: 'http://demo.invalid', SUPABASE_SERVICE_ROLE_KEY: 'demo',
};
export let handler: (req: Request) => Promise<Response>;
(globalThis as any).Deno = {
  env: { get: (key: string) => settings[key] },
  serve: (h: typeof handler) => { handler = h; },
};
