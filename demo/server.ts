import { handler } from './deno';
import 'pg-api-server'; // supabase/functions/pg-api/index.ts, set in vite.config.ts

let last: Promise<unknown> = Promise.resolve();

/** Answers a request the way the hosted server would, one at a time, without leaving the browser. */
export function handle(path: string, init: RequestInit = {}): Promise<Response> {
  if (path === '/admin/ai') {
    return Promise.resolve(Response.json({ configured: false, text: "The assistant isn't part of this demo." }));
  }
  const { signal: _signal, ...rest } = init;
  const answer = last.then(() => handler(new Request(`http://demo.invalid/pg-api${path}`, rest)));
  last = answer.catch(() => undefined);
  return answer;
}
