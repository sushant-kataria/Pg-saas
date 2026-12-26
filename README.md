# KirayePay

Rent, rooms, tenants, dues, invoices and KYC for PG owners. One app, many PGs, each paying a monthly subscription.

## What works

- An owner signs up, creates their PG, types their own room numbers, adds tenants and makes invoices. The app's Setup guide walks them through it.
- Each PG has its own room types, rents, deposit, geyser charge and rent due rule, all changed in Settings.
- Rent invoices and security deposit receipts, each with a PDF.
- The server keeps each PG's records apart: every query is held to the signed-in person's PG (`supabase/functions/pg-api/scope.ts`), and the database refuses links between two PGs.
- Photos, IDs and forms sit in private file storage. The database keeps only where they are, and an owner gets a link that ends after an hour.

## What doesn't exist yet

- **Sign-up is open for testing only.** The main website shows the homepage (`pages/Home.tsx`), and its buttons open WorkOS, which still runs in its test environment. The made-up-data demo (`VITE_DEMO=1`, see `demo/README.md`) has a Vercel project and address of its own.
- Two made-up PGs were checked on that Supabase project (`supabase/tests/live.ts`), with a stand-in for sign-in. The live WorkOS pages open and accept the redirect, but no real account has been through the app yet.
- Subscription charging: a PG has a `plan_status`, but there is no price, trial length or payment provider.
- Adding a caretaker from the app, and the Android project.
- Tax wording on invoices needs a chartered accountant's check before owners rely on it.

## Website switches

Each is a Vercel setting that takes effect on the next deploy.

- `VITE_DEMO`: `1` only on the demo project, `0` on the main one.
- `VITE_SIGNUP_OPEN`: `1` on the main project. Without it the buttons say "Opening soon". It needs WorkOS to accept the website's redirect address and `WORKOS_API_KEY` to be saved in Supabase.
- `VITE_SHOW_PRICE`: set to `1` to show the monthly price. Vercel's free plan is for non-commercial use, so move to a paid plan first.

## Run it

1. In KirayePay's own Supabase project, run the files in `supabase/migrations` in order, then deploy `supabase/functions/pg-api` without Supabase's own JWT check, because the server checks the WorkOS sign-in itself. The live copy loads one pinned commit from this repo, so deploy again after a server change. If the repo goes private, deploy the folder itself with the Supabase CLI.
2. Copy `.env.example` to `.env.local` and fill it in from KirayePay's own Supabase and WorkOS projects. Never use another app's.
3. `npm install`
4. `npm run dev`

`npm run build` makes the website. `node --test tests/*.test.mjs` runs the rent, dues and room number tests. `supabase/tests/two-pgs.mjs` tries every route as the wrong owner.

## Rules

- No real tenant's name, number, photo or ID in this repo, including in samples and tests.
- No keys in the code. The website reads `VITE_` values, and the server reads Supabase secrets.
