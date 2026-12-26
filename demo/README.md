# Demo build

`VITE_DEMO=1 npm run build` makes a website with no database and no sign-in service. The real
server code (`supabase/functions/pg-api/index.ts`) runs inside the visitor's browser, on made-up
data held in that one tab. Nothing is sent anywhere, and it is gone when the tab closes.

`vite.config.ts` swaps in the stand-ins below only when `VITE_DEMO` is `1`. The normal build has none of this.

- `db.ts`: the parts of the Supabase client that the server uses, over plain arrays. Keep its rules in step with `supabase/migrations`.
- `authkit.tsx`: the start screen and the "made-up data" bar, in place of WorkOS.
- `server.ts`, `scope-storage.ts`, `jose.ts`, `deno.ts`: what the server needs to run in a browser.
- `seed.ts`: the filled sample PG, made through the server's own routes.
