# KirayePay

Rent, rooms, tenants, dues, invoices and KYC for PG owners. One app, many PGs, each paying a monthly subscription.

## What works

- An owner signs up, creates their PG, types their own room numbers, adds tenants and makes invoices. The app's Setup guide walks them through it.
- Each PG has its own room types, rents, deposit, geyser charge and rent due rule, all changed in Settings.
- Rent invoices and security deposit receipts, each with a PDF.
- The server keeps each PG's records apart: every query is held to the signed-in person's PG (`supabase/functions/pg-api/scope.ts`), and the database refuses links between two PGs.
- Photos, IDs and forms sit in private file storage. The database keeps only where they are, and an owner gets a link that ends after an hour.

## What doesn't exist yet

- **No real owner or tenant can use it yet.** The website runs the made-up-data demo (`VITE_DEMO=1`, see `demo/README.md`), which also has a Vercel project and address of its own. KirayePay's own Supabase and WorkOS projects are set up. Real sign-up goes on once the WorkOS redirect address and the `WORKOS_API_KEY` secret are saved: then set `VITE_DEMO` to `0` on the main Vercel project and redeploy.
- Two made-up PGs were checked on that Supabase project (`supabase/tests/live.ts`), with a stand-in for sign-in. Real WorkOS sign-in is untested.
- Subscription charging: a PG has a `plan_status`, but there is no price, trial length or payment provider.
- Adding a caretaker from the app, a sales page and the Android project.
- Tax wording on invoices needs a chartered accountant's check before owners rely on it.

## Run it

1. In KirayePay's own Supabase project, run the files in `supabase/migrations` in order, then deploy `supabase/functions/pg-api` without Supabase's own JWT check, because the server checks the WorkOS sign-in itself. The live copy loads one pinned commit from this repo, so deploy again after a server change. If the repo goes private, deploy the folder itself with the Supabase CLI.
2. Copy `.env.example` to `.env.local` and fill it in from KirayePay's own Supabase and WorkOS projects. Never use another app's.
3. `npm install`
4. `npm run dev`

`npm run build` makes the website. `node --test tests/*.test.mjs` runs the rent, dues and room number tests. `supabase/tests/two-pgs.mjs` tries every route as the wrong owner.

## Rules

- No real tenant's name, number, photo or ID in this repo, including in samples and tests.
- No keys in the code. The website reads `VITE_` values, and the server reads Supabase secrets.
