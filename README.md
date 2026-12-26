# KirayePay

Rent, rooms, tenants, dues, invoices and KYC for PG owners. One app, many PGs, each paying a monthly subscription.

## What works

- An owner signs up, creates their PG, types their own room numbers, adds tenants and makes invoices. The app's Setup guide walks them through it.
- Each PG has its own room types, rents, deposit, geyser charge and rent due rule, all changed in Settings.
- Rent invoices and security deposit receipts, each with a PDF.
- The server keeps each PG's records apart: every query is held to the signed-in person's PG (`supabase/functions/pg-api/scope.ts`), and the database refuses links between two PGs.

## What doesn't exist yet

- **No real owner or tenant can use it yet.** Only the made-up-data demo (`VITE_DEMO=1`, see `demo/README.md`) is meant for the web so far. Real use needs KirayePay's own Supabase and WorkOS projects.
- It has been tested with made-up data on a local Postgres and stand-in sign-in, not on real Supabase or WorkOS.
- Subscription charging: a PG has a `plan_status`, but there is no price, trial length or payment provider.
- Adding a caretaker from the app, a sales page and the Android project.
- Tax wording on invoices needs a chartered accountant's check before owners rely on it.

## Run it

1. In KirayePay's own Supabase project, run the files in `supabase/migrations` in order, then deploy `supabase/functions/pg-api`.
2. Copy `.env.example` to `.env.local` and fill it in from KirayePay's own Supabase and WorkOS projects. Never use another app's.
3. `npm install`
4. `npm run dev`

`npm run build` makes the website. `node --test tests/*.test.mjs` runs the rent, dues and room number tests.

## Rules

- No real tenant's name, number, photo or ID in this repo, including in samples and tests.
- No keys in the code. The website reads `VITE_` values, and the server reads Supabase secrets.
