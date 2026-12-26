/**
 * Runs the two-PG check inside Supabase, against the real database and file storage.
 * Deploy it for a moment under the server's own name, pg-api, with an index.ts holding only:
 *   import { serveCheck } from "<this file>"; serveCheck("<a long random word>");
 * open the function's address with ?key=<that word>&forceFunctionRegion=<the database's region>,
 * since a server far from the database is too slow to finish in time, then deploy the real server over it.
 * It refuses to run once any PG is in the database.
 */
import { call, realServe } from "./stand-in-login.ts";
import "../functions/pg-api/index.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { checkTwoPgs, cleanUp } from "./two-pgs.mjs";

const url = Deno.env.get("SUPABASE_URL")!;
const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

async function checkLinks(link: string) {
  const opened = await fetch(link);
  await opened.body?.cancel();
  if (!opened.ok) throw new Error(`A file link gave ${opened.status}`);
  const bare = await fetch(link.split("?")[0].replace("/object/sign/", "/object/public/"));
  await bare.body?.cancel();
  if (bare.ok) throw new Error("A tenant's file opened without a link");
  // The key that ships in the website reads nothing by itself.
  const web = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false } });
  for (const table of ["pgs", "settings", "tenants", "payments", "invoices"]) {
    const { data, error } = await web.from(table).select("*");
    if (!error || data?.length) throw new Error(`${table} can be read without signing in`);
  }
  if ((await web.storage.from("tenant-files").list("")).data?.length) throw new Error("Files can be listed");
}

export function serveCheck(key: string) {
  realServe(async (req) => {
    if (new URL(req.url).searchParams.get("key") !== key) return new Response("Not found", { status: 404 });
    await cleanUp(db); // whatever a check that was cut short left behind
    const { count } = await db.from("pgs").select("id", { count: "exact", head: true });
    if (count !== 0) return Response.json({ error: "There is already a PG here.", count }, { status: 409 });
    let result: Record<string, unknown>;
    try {
      result = { passed: await checkTwoPgs(call, db, { live: true, checkLinks }) };
    } catch (e) {
      result = { failed: e instanceof Error ? e.message : String(e) };
    }
    await cleanUp(db);
    const left = await db.from("pgs").select("id", { count: "exact", head: true });
    return Response.json({ ...result, pgsLeft: left.count });
  });
}
