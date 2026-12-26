# KirayePay

Rent, rooms, tenants, dues and KYC for PG owners. One app, many PGs, each paying a monthly subscription.

## Where this stands

This is the starting code, reused from a single-PG app. **It can't take real tenants yet.**

- The server (`supabase/functions/pg-api`) doesn't separate one PG's data from another's. That comes first.
- There is no database schema yet. `supabase/reference` shows how the old app stored things.
- The PG's name and the owner's name are stand-ins in `lib/brand.ts`.
- Rent rates (`lib/rent.ts`) and the fixed deposit of 2,000 rupees (`components/SecurityDeposit.tsx`, `pg-api`) are the old app's values and must become settings for each PG.
- Not included: sales page, logo, analytics, police verification PDF, Android project, demo records.

## Run it

1. Copy `.env.example` to `.env.local` and fill it in from KirayePay's own Supabase and WorkOS projects. Never use another app's.
2. `npm install`
3. `npm run dev`

`npm run build` makes the website. `node --test tests/*.test.mjs` runs the rent and dues tests.

## Rules

- No real tenant's name, number, photo or ID in this repo, including in samples and tests.
- No keys in the code. The website reads `VITE_` values, and the server reads Supabase secrets.
