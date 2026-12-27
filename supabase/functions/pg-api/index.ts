/**
 * KirayePay server. One database holds many PGs; scope.ts keeps each request inside one of them.
 * supabaseAdmin below only ever sees the signed-in person's PG. rootDb sees everything and is
 * used for two things: finding out which PG a login, a form link or an invitation belongs to, and
 * the payments that open a new PG.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5.9.6";
import { buildModelList, generateWithFallback } from "./gemini.ts";
import { isKycPending, mobileKey, phoneMatches } from "./kyc.ts";
import { currentPg, enterPg, runInScope, scopedClient } from "./scope.ts";
import { indiaMonth, indiaToday } from "./dates.ts";
import {
  baseRentFor, canTakeWhole, findRoomType, parseRoomTypes, type Occupancy, type RoomType,
} from "./rent-rules.ts";
import {
  buyerOf, depositLines, GST_FREE_RENT_LIMIT, INVOICE_KINDS, rentLines, sellerOf, type InvoiceKind,
} from "./invoices.ts";
import { BillingError, checkOrders, record, startOrder, unusedPayment } from "./billing.ts";
import { type Gateway, gatewayFrom, paysHere } from "./gateways.ts";

const WORKOS_CLIENT_ID = Deno.env.get("WORKOS_CLIENT_ID") || "";
if (!WORKOS_CLIENT_ID) throw new Error("Set the WORKOS_CLIENT_ID secret.");
const WORKOS_API_KEY = Deno.env.get("WORKOS_API_KEY") || "";
const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY") || "";

/** Addresses of this PG's owner and caretakers, which can't also be a resident's login. */
async function isReservedEmail(email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  const { data, error } = await rootDb.from("pg_members").select("id")
    .eq("pg_id", currentPg()).eq("email", email.toLowerCase().trim()).limit(1);
  if (error) throw new HttpError("Could not verify email. Try again.", 503);
  return (data || []).length > 0;
}
/** Tables a caretaker may read through GET /admin/table. */
const CARETAKER_TABLES = new Set(["rooms", "tenants", "payments", "room_history"]);
/** Tenant fields a caretaker never receives (ID scans, private details, login links). */
const CARETAKER_HIDDEN_TENANT_FIELDS = [
  "email",
  "workos_user_id",
  "address",
  "home_address",
  "photo",
  "id_type_1",
  "id_file_1",
  "id_type_2",
  "id_file_2",
  "office_name",
  "office_address",
  "father_name",
  "emergency_name",
  "emergency_phone",
  "notes",
  "application_token",
  "application_submitted_at",
  "rejected_at",
  "approved_at",
  "has_photo",
  "has_id_file_1",
  "has_id_file_2",
  "deposit_deduction_reason",
];
/**
 * Whether the KYC form is still to be filled goes out as one yes/no value, worked
 * out here because the fields it depends on are the ones being removed.
 */
function caretakerTenantRow(row: any) {
  const out: Record<string, unknown> = { ...row, kyc_pending: isKycPending(row) };
  for (const f of CARETAKER_HIDDEN_TENANT_FIELDS) delete out[f];
  return out;
}
/** Tenant columns too big for lists: the photo and the two ID scans (about 7 MB in all). */
const TENANT_HEAVY_COLUMNS = ["photo", "id_file_1", "id_file_2"] as const;
function depositMethod(value: unknown): string {
  if (value === "Cash" || value === "UPI" || value === "Bank transfer") return value;
  throw new HttpError("Choose how the deposit was paid: cash, UPI or bank transfer.", 400);
}

/**
 * The deposit fields for a tenant who is joining. The amount is whatever the owner took; when
 * the screen sends none, it is the PG's usual deposit. Zero means no deposit was taken.
 */
function depositFields(body: Record<string, any>, settings: PgSettings, joinDate: string | null) {
  const raw = body.depositAmount ?? settings.default_deposit;
  const amount = Number(raw);
  if (raw === "" || !Number.isFinite(amount) || amount < 0 || amount > 10_000_000) {
    throw new HttpError("Enter the deposit amount, or 0 if there is none.", 400);
  }
  if (amount === 0) return {};
  const today = indiaToday();
  return {
    deposit_amount: amount,
    deposit_method: depositMethod(body.depositMethod),
    deposit_received_at: joinDate && joinDate <= today ? joinDate : today,
  };
}

/**
 * Every tenants column but the big ones, for list loads. Postgres then never reads the big
 * columns at all. Add a new tenants column here too, or lists won't show it.
 */
const TENANT_LIST_COLUMNS = [
  "deposit_amount", "deposit_received_at", "deposit_method", "deposit_refunded_at", "deposit_refund_method",
  "deposit_deduction", "deposit_deduction_reason", "due_on_first",
  "id", "name", "roomNumber", "joinDate", "status", "rentStatus",
  "phone", "email", "rentAmount", "created_at", "address",
  "application_status", "id_type_1", "id_type_2", "home_address",
  "emergency_name", "emergency_phone", "office_name", "office_address",
  "father_name", "workos_user_id", "rejected_at", "approved_at", "left_date",
  "notes", "application_token", "application_submitted_at", "followup_date",
  "followup_label", "occupancy", "uses_geyser", "rent_override",
].join(",");

/** Adds has_photo / has_id_file_1 / has_id_file_2 to list rows, without reading the files. */
async function withHeavyFlags(rows: any[]): Promise<any[]> {
  const present: Record<string, Set<string>> = {};
  await Promise.all(
    TENANT_HEAVY_COLUMNS.map(async (col) => {
      const found = await readAll(() =>
        supabaseAdmin.from("tenants").select("id").not(col, "is", null).neq(col, ""));
      present[col] = new Set(found.map((r: any) => String(r.id)));
    })
  );
  return rows.map((r) => ({
    ...r,
    photo: null,
    id_file_1: null,
    id_file_2: null,
    has_photo: present.photo.has(String(r.id)),
    has_id_file_1: present.id_file_1.has(String(r.id)),
    has_id_file_2: present.id_file_2.has(String(r.id)),
  }));
}
const GEMINI_MODEL = Deno.env.get("GEMINI_MODEL") || "gemini-3.1-flash-lite";
// Tried in order when the main model is busy or not available to this key.
const GEMINI_FALLBACK_MODELS = (
  Deno.env.get("GEMINI_FALLBACK_MODELS") || "gemini-3.5-flash-lite,gemini-3.5-flash"
).split(",");

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const rootDb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const supabaseAdmin = scopedClient(rootDb);

const JWKS = createRemoteJWKSet(
  new URL(`https://api.workos.com/sso/jwks/${WORKOS_CLIENT_ID}`)
);

const workosUserEmailCache = new Map<
  string,
  { email: string; expiresAt: number }
>();

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-workos-token",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  // Lets the phone skip the extra permission check before each call for a day
  // (browsers cap it lower, Chrome at 2 hours).
  "Access-Control-Max-Age": "86400",
};

const FILE_PREFIX = "file:";

function json(data: unknown, status = 200): Response {
  // A stored file's path never leaves the server. Routes that show files send links instead.
  const body = JSON.stringify(data, (_key, v) => typeof v === "string" && v.startsWith(FILE_PREFIX) ? null : v);
  return new Response(body, {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errResponse(message: string, status = 400): Response {
  return json({ error: message }, status);
}

async function resolveWorkosEmail(
  sub: string,
  jwtPayload: Record<string, unknown>
): Promise<string | null> {
  if (
    typeof jwtPayload.email === "string" &&
    jwtPayload.email.includes("@") &&
    jwtPayload.email_verified === true
  ) {
    return jwtPayload.email.toLowerCase().trim();
  }

  const cached = workosUserEmailCache.get(sub);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.email;
  }

  if (!WORKOS_API_KEY) return null;

  try {
    const res = await fetch(
      `https://api.workos.com/user_management/users/${encodeURIComponent(sub)}`,
      {
        headers: { Authorization: `Bearer ${WORKOS_API_KEY}` },
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const email =
      data?.email_verified === true && typeof data.email === "string" ? data.email.toLowerCase().trim() : null;
    if (email) {
      workosUserEmailCache.set(sub, {
        email,
        expiresAt: Date.now() + 5 * 60 * 1000,
      });
    }
    return email;
  } catch (e) {
    console.error("Failed to fetch WorkOS user email:", e);
    return null;
  }
}

interface VerifiedCaller {
  workosUserId: string;
  email: string | null;
  /** none: signed in, but not part of any PG yet. */
  role: "owner" | "tenant" | "caretaker" | "none";
  tenantId: number | null;
  /** True when this login may start a PG of its own. */
  canStartPg: boolean;
}

async function authenticateRequest(req: Request): Promise<VerifiedCaller> {
  const token = req.headers.get("x-workos-token")?.trim();
  if (!token) {
    throw new HttpError("Missing WorkOS authentication token.", 401);
  }

  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(token, JWKS);
    payload = verified.payload as Record<string, unknown>;
  } catch (e) {
    console.error("WorkOS JWT verification failed:", e);
    throw new HttpError("Invalid or expired session. Please sign in again.", 401);
  }

  const sub = typeof payload.sub === "string" ? payload.sub : "";
  if (!sub) {
    throw new HttpError("Token missing subject claim.", 401);
  }

  const verifiedEmail = await resolveWorkosEmail(sub, payload);

  if (!verifiedEmail) throw new HttpError("Verify your email before signing in.", 403);
  const base = { workosUserId: sub, email: verifiedEmail };

  // Staff first, so an owner or caretaker is never treated as a resident.
  const member = await findMember(sub, verifiedEmail);
  if (member) {
    enterPg(member.pg_id);
    return { ...base, role: member.role, tenantId: null, canStartPg: false };
  }

  const tenant = await findResident(sub, verifiedEmail);
  if (tenant) {
    enterPg(tenant.pg_id);
    const lives = tenant.status !== "Left" &&
      tenant.application_status !== "pending" && tenant.application_status !== "rejected";
    return { ...base, role: "tenant", tenantId: Number(tenant.id), canStartPg: !lives };
  }
  return { ...base, role: "none", tenantId: null, canStartPg: true };
}

/** The PG this login runs. An email added before the first sign-in is tied to the login here. */
async function findMember(sub: string, email: string) {
  const fields = "id, pg_id, role, workos_user_id";
  const linked = await rootDb.from("pg_members").select(fields).eq("workos_user_id", sub).maybeSingle();
  if (linked.error) throw new HttpError("Authorization lookup failed.", 500);
  if (linked.data) return linked.data;
  const { data, error } = await rootDb.from("pg_members").update({ workos_user_id: sub })
    .eq("email", email).is("workos_user_id", null).select(fields).maybeSingle();
  if (error) throw new HttpError("Authorization lookup failed.", 500);
  return data;
}

/**
 * The resident record for this login. Someone can have lived in more than one PG, so the place
 * they live in now comes before one they left or only applied to.
 */
async function findResident(sub: string, email: string) {
  const fields = "id, pg_id, status, application_status, workos_user_id";
  const [linked, byEmail] = await Promise.all([
    rootDb.from("tenants").select(fields).eq("workos_user_id", sub),
    rootDb.from("tenants").select(fields).eq("email", email).is("workos_user_id", null),
  ]);
  if (linked.error || byEmail.error) throw new HttpError("Authorization lookup failed.", 500);
  const rank = (t: any) =>
    (t.status === "Left" ? 8 : 0) +
    (t.application_status === "rejected" ? 4 : t.application_status === "pending" ? 2 : 0) +
    (t.workos_user_id ? 0 : 1);
  const best = [...(linked.data || []), ...(byEmail.data || [])]
    .sort((a: any, b: any) => rank(a) - rank(b) || Number(a.id) - Number(b.id))[0];
  if (!best) return null;
  if (!best.workos_user_id) {
    const { error } = await rootDb.from("tenants").update({ workos_user_id: sub })
      .eq("id", best.id).eq("email", email).is("workos_user_id", null);
    if (error) throw new HttpError("Could not link this login. Try again.", 500);
  }
  return best;
}

class HttpError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// Prepare a passwordless identity, never a session. Only verified sign-in links it.
async function prepareResident(email: string) {
  if (!WORKOS_API_KEY || (await isReservedEmail(email)) || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
  try {
    const { data: row, error } = await supabaseAdmin.from("tenants")
      .select("status,application_status,application_submitted_at,workos_user_id")
      .eq("email", email).maybeSingle();
    if (error || !row || row.workos_user_id || row.status === "Left" ||
        row.application_status === "rejected" ||
        (!row.application_submitted_at && row.application_status !== "approved")) return;

    const url = "https://api.workos.com/user_management/users";
    const headers = { Authorization: "Bearer " + WORKOS_API_KEY, "Content-Type": "application/json" };
    const signal = AbortSignal.timeout(4500);
    const lookup = await fetch(url + "?email=" + encodeURIComponent(email), { headers, signal });
    if (!lookup.ok) throw new Error();
    const users = (await lookup.json()).data;
    if (!Array.isArray(users) || users.length) return;
    const created = await fetch(url, {
      method: "POST", headers, signal, body: JSON.stringify({ email, email_verified: false }),
    });
    if (!created.ok) console.warn("Resident provisioning failed", created.status);
    await created.body?.cancel();
  } catch {
    // The KYC submission is durable. A later login retries without resubmitting KYC.
    console.warn("Resident provisioning unavailable");
  }
}

async function findCallerTenant(caller: VerifiedCaller) {
  if (!caller.tenantId) return null;
  const { data, error } = await supabaseAdmin.from("tenants").select("*")
    .eq("id", caller.tenantId).maybeSingle();
  if (error) throw new HttpError(error.message, 500);
  return data;
}

interface PgSettings {
  pgName: string;
  address: string;
  managerName: string;
  managerPhone: string;
  room_types: RoomType[];
  geyser_charge: number;
  default_deposit: number;
  rent_due_rule: "joining" | "first";
  gstin: string | null;
  pan: string | null;
  sac_code: string | null;
  invoice_note: string | null;
}

async function getSettings(): Promise<PgSettings> {
  const { data, error } = await supabaseAdmin.from("settings").select("*").single();
  if (error || !data) throw new HttpError("Could not read the PG's settings. Try again.", 500);
  return {
    ...data,
    geyser_charge: Number(data.geyser_charge || 0),
    default_deposit: Number(data.default_deposit || 0),
  };
}

/** Reads every row, past the 1,000 a single request returns. */
async function readAll(query: () => any): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().order("id", { ascending: true }).range(from, from + 999);
    if (error) throw new HttpError(error.message, 500);
    rows.push(...(data || []));
    if ((data || []).length < 1000) return rows;
  }
}

async function getRoomByNumber(roomNumber: string | null | undefined) {
  const clean = roomNumber ? String(roomNumber).trim() : "";
  if (!clean) return null;
  const { data } = await supabaseAdmin
    .from("rooms")
    .select("*")
    .eq("number", clean)
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  return data || null;
}

function parseOccupancy(v: unknown): Occupancy {
  return v === "whole_room" ? "whole_room" : "bed";
}

/**
 * Works out a tenant's monthly rent from their room type, bed or whole room, and geyser.
 * A custom rent (rent_override) always wins. Returns null when there is nothing to work from.
 */
async function resolveTenantRent(
  t: { roomNumber?: string | null; occupancy?: string | null; uses_geyser?: boolean | null; rent_override?: number | null },
  settings?: PgSettings
): Promise<number | null> {
  if (t.rent_override !== null && t.rent_override !== undefined && Number.isFinite(Number(t.rent_override))) {
    return Number(t.rent_override);
  }
  const room = await getRoomByNumber(t.roomNumber);
  if (!room) return null;
  const s = settings || (await getSettings());
  const base = baseRentFor(findRoomType(s.room_types, room.type), parseOccupancy(t.occupancy));
  if (base === null) return null;
  return base + (t.uses_geyser ? s.geyser_charge : 0);
}

/** A shared room taken whole by one tenant can't take a second tenant, and the other way round. */
async function assertRoomFits(
  roomNumber: string | null | undefined,
  tenantId: number | number[] | null,
  occupancy: Occupancy
) {
  const clean = roomNumber ? String(roomNumber).trim() : "";
  if (!clean) return;
  const { data: others } = await supabaseAdmin
    .from("tenants")
    .select("id, name, occupancy")
    .eq("roomNumber", clean)
    .neq("status", "Left")
    .or("application_status.is.null,application_status.neq.pending");
  const skip = new Set((Array.isArray(tenantId) ? tenantId : tenantId ? [tenantId] : []).map(Number));
  const list = (others || []).filter((o: any) => !skip.has(Number(o.id)));
  const whole = list.find((o: any) => o.occupancy === "whole_room");
  const room = await getRoomByNumber(clean);
  if (!whole && occupancy === "bed" && room && list.length >= Number(room.capacity)) {
    throw new HttpError(`Room ${clean} is full. Pick another room.`, 409);
  }
  if (whole) {
    throw new HttpError(`Room ${clean} is taken as a whole room by ${whole.name}.`, 409);
  }
  if (occupancy === "whole_room" && list.length > 0) {
    throw new HttpError(
      `Room ${clean} already has ${list.map((o: any) => o.name).join(", ")}, so it can't be taken as a whole room.`,
      409
    );
  }
}

/** Sets a room's occupancy and status from the tenants actually in it. */
async function recomputeRoomOccupancy(roomNumber: string | null | undefined) {
  const roomRow = await getRoomByNumber(roomNumber);
  if (!roomRow) return;
  const { data: active } = await supabaseAdmin
    .from("tenants")
    .select("id, rentAmount, occupancy")
    .eq("roomNumber", roomRow.number)
    .neq("status", "Left")
    .or("application_status.is.null,application_status.neq.pending");
  const list = active || [];
  const cap = Number(roomRow.capacity || 1);
  const takenWhole = list.some((t: any) => t.occupancy === "whole_room");
  const nextOcc = takenWhole ? cap : Math.min(cap, list.length);
  const nextStatus = nextOcc >= cap ? "Occupied" : nextOcc === 0 && roomRow.status === "Maintenance"
    ? "Maintenance" : "Available";
  await supabaseAdmin
    .from("rooms")
    .update({ current_occupancy: nextOcc, status: nextStatus })
    .eq("id", roomRow.id);
}

/** Sets this month's rent snapshot for one tenant (used when a rent change should apply now). */
async function setCurrentMonthRentSnapshot(tenantRow: any, rent: number) {
  const month = indiaMonth();
  const { data: stay } = await supabaseAdmin
    .from("room_history")
    .select("id")
    .eq("tenant_id", tenantRow.id)
    .eq("billing_month", month)
    .eq("event_type", "Stay")
    .limit(1)
    .maybeSingle();
  if (stay?.id) {
    await supabaseAdmin.from("room_history").update({ monthly_rent: rent }).eq("id", stay.id);
  } else if (tenantRow.roomNumber) {
    await supabaseAdmin.from("room_history").insert({
      room_number: tenantRow.roomNumber,
      tenant_id: tenantRow.id,
      tenant_name: tenantRow.name,
      tenant_phone: tenantRow.phone || null,
      billing_month: month,
      event_type: "Stay",
      monthly_rent: rent,
      notes: "Rent changed this month",
    });
  }
}

/**
 * Puts a tenant in another room. Their profile, documents and payments stay with them; only the
 * room, the rent the new room works out to, and the chosen month's rent snapshot change. Earlier
 * months keep the room they were billed in. Callers check the room fits and recount rooms.
 */
async function relocateTenant(
  existing: any,
  toRoomNumber: string,
  opts: {
    occupancy: Occupancy;
    usesGeyser: boolean;
    rentOverride: number | null;
    effectiveMonth: string;
    moveCurrentMonthPayments: boolean;
    note: string;
  }
) {
  const fromRoom = existing.roomNumber ? String(existing.roomNumber).trim() : null;
  const nextRent =
    (await resolveTenantRent({
      roomNumber: toRoomNumber,
      occupancy: opts.occupancy,
      uses_geyser: opts.usesGeyser,
      rent_override: opts.rentOverride,
    })) ?? Number(existing.rentAmount || 0);

  const { data: updated, error: updErr } = await supabaseAdmin
    .from("tenants")
    .update({
      roomNumber: toRoomNumber,
      rentAmount: nextRent,
      occupancy: opts.occupancy,
      uses_geyser: opts.usesGeyser,
      rent_override: opts.rentOverride,
    })
    .eq("id", existing.id)
    .select("*")
    .single();
  if (updErr) throw new HttpError(updErr.message, 500);

  // The chosen month's rent snapshot follows the tenant to the new room; earlier months stay as they were.
  const { data: existingStay } = await supabaseAdmin
    .from("room_history")
    .select("id")
    .eq("tenant_id", existing.id)
    .eq("billing_month", opts.effectiveMonth)
    .eq("event_type", "Stay")
    .limit(1)
    .maybeSingle();
  if (existingStay?.id) {
    await supabaseAdmin
      .from("room_history")
      .update({ room_number: toRoomNumber, monthly_rent: nextRent, notes: opts.note })
      .eq("id", existingStay.id);
  } else {
    await supabaseAdmin.from("room_history").insert({
      room_number: toRoomNumber,
      tenant_id: existing.id,
      tenant_name: existing.name,
      tenant_phone: existing.phone || "",
      billing_month: opts.effectiveMonth,
      event_type: "Stay",
      monthly_rent: nextRent,
      notes: opts.note,
    });
  }

  // Permanent record of the move, shown on the tenant's room timeline.
  await supabaseAdmin.from("room_history").insert({
    room_number: toRoomNumber,
    tenant_id: existing.id,
    tenant_name: existing.name,
    tenant_phone: existing.phone || "",
    billing_month: opts.effectiveMonth,
    event_type: "Transferred",
    from_room: fromRoom,
    to_room: toRoomNumber,
    monthly_rent: nextRent,
    notes: opts.note,
  });

  if (opts.moveCurrentMonthPayments) {
    await supabaseAdmin
      .from("payments")
      .update({ room_number: toRoomNumber })
      .eq("tenantId", existing.id)
      .eq("billing_month", opts.effectiveMonth);
  }
  return updated;
}

function parseEffectiveMonth(raw: unknown): string {
  return typeof raw === "string" && /^\d{4}-\d{2}$/.test(raw) ? raw : indiaMonth();
}

const lastSnapshotCheck = new Map<number, { month: string; at: number }>();

/**
 * Makes sure every active tenant has a rent snapshot for the current month. Dues are worked out
 * from these snapshots, so without one a tenant would show nothing due for the month, and a rent
 * change made during the month would rewrite what this month was billed.
 */
async function ensureMonthlySnapshots() {
  const month = indiaMonth();
  const pg = currentPg();
  const last = lastSnapshotCheck.get(pg);
  if (last?.month === month && Date.now() - last.at < 60_000) return;
  lastSnapshotCheck.set(pg, { month, at: Date.now() });

  const [tenants, stays] = await Promise.all([
    readAll(() => supabaseAdmin.from("tenants")
      .select("id, name, phone, roomNumber, rentAmount, joinDate, application_status")
      .neq("status", "Left").not("roomNumber", "is", null)),
    readAll(() => supabaseAdmin.from("room_history").select("id, tenant_id")
      .eq("billing_month", month).eq("event_type", "Stay")),
  ]);
  const have = new Set(stays.map((h: any) => String(h.tenant_id)));
  const missing = tenants.filter(
    (t: any) =>
      t.roomNumber &&
      t.application_status !== "pending" &&
      t.application_status !== "rejected" &&
      String(t.joinDate || "").slice(0, 7) <= month &&
      !have.has(String(t.id))
  );
  if (missing.length === 0) return;
  await supabaseAdmin.from("room_history").insert(
    missing.map((t: any) => ({
      room_number: t.roomNumber,
      tenant_id: t.id,
      tenant_name: t.name,
      tenant_phone: t.phone || null,
      billing_month: month,
      event_type: "Stay",
      monthly_rent: Number(t.rentAmount || 0),
      notes: "Monthly rent snapshot",
    }))
  );
}

function generateInviteToken(): string {
  const randomBytes = new Uint8Array(18);
  crypto.getRandomValues(randomBytes);
  return Array.from(randomBytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Read only identifiers for candidate selection. Never prefill by mobile alone.
async function currentMobileMatches(phone: string) {
  const { data, error } = await supabaseAdmin.from("tenants")
    .select("id,phone,roomNumber,status").neq("status", "Left")
    .like("phone", "%" + phone.split("").join("%") + "%");
  if (error) throw new HttpError("Could not check the mobile number. Try again.", 503);
  return phoneMatches(data || [], phone);
}

async function checkNewLoginEmail(email: string, exclude?: number) {
  if (!email) return;
  const { data, error } = await supabaseAdmin.from("tenants").select("id").eq("email", email);
  if (error) throw new HttpError("Could not verify email. Try again.", 503);
  if (data?.some(row => Number(row.id) !== exclude)) {
    throw new HttpError("Check the registered mobile and email with the PG office before continuing.", 409);
  }
}

async function ownerMobile(value: unknown, exclude?: number) {
  const phone = mobileKey(value);
  if (!phone) throw new HttpError("Enter a 10-digit mobile number, optionally with +91.", 400);
  if ((await currentMobileMatches(phone)).some(row => Number(row.id) !== exclude)) {
    throw new HttpError("Mobile already in use. Check Tenants and Applications before adding another record.", 409);
  }
  return phone;
}

async function findTenantByRoomAndPhone(room: string, phone: string) {
  const matches = await currentMobileMatches(phone);
  if (!matches.length) return null;
  if (matches.length !== 1 || (room && String(matches[0].roomNumber || "").toLowerCase() !== room.toLowerCase())) {
    throw new HttpError("Check the room and mobile or ask the office for your personal KYC link.", 409);
  }
  const { data, error } = await supabaseAdmin.from("tenants").select("*")
    .eq("id", matches[0].id).eq("phone", matches[0].phone).neq("status", "Left").single();
  if (error || !data) throw new HttpError("Resident details changed. Please try again.", 409);
  return data;
}

function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!user || !domain) return "***";
  const prefix = user.slice(0, Math.min(2, user.length));
  return `${prefix}***@${domain}`;
}

async function parseJson(req: Request): Promise<Record<string, any>> {
  try {
    return (await req.json()) || {};
  } catch {
    throw new HttpError("Invalid JSON request body.", 400);
  }
}

const SCREENSHOT_BUCKET = "payment-screenshots";
const SCREENSHOT_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const MAX_SCREENSHOT_BYTES = 3 * 1024 * 1024;

async function uploadPaymentScreenshot(tenantId: number, dataUrl: string): Promise<string> {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(dataUrl);
  if (!match) {
    throw new HttpError("Screenshot must be a JPG, PNG or WebP image.", 400);
  }
  const mime = match[1];
  const binary = atob(match[2].replace(/\s+/g, ""));
  if (binary.length > MAX_SCREENSHOT_BYTES) {
    throw new HttpError("Screenshot is too large. Please upload a smaller image.", 400);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const path = `${currentPg()}/${tenantId}/${crypto.randomUUID()}.${SCREENSHOT_TYPES[mime]}`;
  const { error } = await rootDb.storage
    .from(SCREENSHOT_BUCKET)
    .upload(path, bytes, { contentType: mime, upsert: false });
  if (error) {
    console.error("Screenshot upload failed:", error);
    throw new HttpError("Could not save the screenshot. Please try again.", 500);
  }
  return path;
}

const TENANT_FILE_BUCKET = "tenant-files";
const TENANT_FILE_TYPES: Record<string, string> = { ...SCREENSHOT_TYPES, "application/pdf": "pdf" };
const MAX_TENANT_FILE_BYTES = 8 * 1024 * 1024;
const FILE_LINK_SECONDS = 3600;

/** Checks an uploaded photo or ID scan, before anything is saved. */
function readTenantFile(dataUrl: string) {
  const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  const ext = match && TENANT_FILE_TYPES[match[1]];
  if (!match || !ext) throw new HttpError("Upload the photo and IDs as JPG, PNG, WebP or PDF.", 400);
  const bytes = Uint8Array.from(atob(match[2].replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  if (bytes.length > MAX_TENANT_FILE_BYTES) throw new HttpError("That file is over 8 MB. Upload a smaller one.", 400);
  return { mime: match[1], ext, bytes };
}

/** Swaps newly uploaded files in a tenant record for the path they are stored at. */
async function storeTenantFiles(next: Record<string, any>): Promise<string[]> {
  const files = TENANT_HEAVY_COLUMNS
    .filter((col) => typeof next[col] === "string" && next[col].startsWith("data:"))
    .map((col) => ({ col, ...readTenantFile(next[col]) }));
  const saved: string[] = [];
  for (const { col, mime, ext, bytes } of files) {
    const path = `${currentPg()}/${crypto.randomUUID()}.${ext}`;
    const { error } = await rootDb.storage.from(TENANT_FILE_BUCKET)
      .upload(path, bytes, { contentType: mime, upsert: false });
    if (error) {
      console.error("Tenant file upload failed:", error);
      await removeTenantFiles(saved);
      throw new HttpError("Could not save the photo or ID. Please try again.", 500);
    }
    next[col] = FILE_PREFIX + path;
    saved.push(next[col]);
  }
  return saved;
}

/** Only ever touches files in this PG's own folder. */
function tenantFilePaths(values: unknown[]): string[] {
  const own = `${FILE_PREFIX}${currentPg()}/`;
  return values
    .filter((v): v is string => typeof v === "string" && v.startsWith(own))
    .map((v) => v.slice(FILE_PREFIX.length));
}

async function removeTenantFiles(values: unknown[]): Promise<void> {
  const paths = tenantFilePaths(values);
  if (!paths.length) return;
  const { error } = await rootDb.storage.from(TENANT_FILE_BUCKET).remove(paths);
  if (error) console.error("Tenant files not removed:", error);
}

/** The same rows, with a link that works for an hour in place of each stored file. */
async function withFileLinks<T extends Record<string, any>>(rows: T[]): Promise<T[]> {
  const paths = tenantFilePaths(rows.flatMap((r) => TENANT_HEAVY_COLUMNS.map((c) => r[c])));
  if (!paths.length) return rows;
  const { data, error } = await rootDb.storage.from(TENANT_FILE_BUCKET).createSignedUrls(paths, FILE_LINK_SECONDS);
  if (error) throw new HttpError("Could not open the photos and IDs. Please try again.", 500);
  const links = new Map((data || []).map((d: any) => [FILE_PREFIX + d.path, d.signedUrl || null]));
  return rows.map((r) => {
    const out: Record<string, any> = { ...r };
    for (const c of TENANT_HEAVY_COLUMNS) if (links.has(out[c])) out[c] = links.get(out[c]);
    return out as T;
  });
}

// Inserts a payment and marks this month's rent as Paid once the month is fully covered.
async function insertPaymentForTenant(
  tenantRow: any,
  opts: {
    amount: number;
    billingMonth: string;
    date: string;
    method: string;
    type: string;
    notes: string | null;
    roomNumber?: string | null;
  }
) {
  const { data: payment, error: insErr } = await supabaseAdmin
    .from("payments")
    .insert({
      tenantId: tenantRow.id,
      tenantName: tenantRow.name,
      room_number: opts.roomNumber ?? tenantRow.roomNumber ?? null,
      billing_month: opts.billingMonth,
      amount: opts.amount,
      date: opts.date,
      type: opts.type,
      method: opts.method,
      notes: opts.notes,
    })
    .select("*")
    .single();
  if (insErr) throw new HttpError(insErr.message, 500);

  const currentCalMonth = indiaMonth();
  if (opts.type === "Rent" && opts.billingMonth >= currentCalMonth && tenantRow.status !== "Left") {
    const { data: monthPays } = await supabaseAdmin
      .from("payments")
      .select("amount")
      .eq("tenantId", tenantRow.id)
      .eq("billing_month", opts.billingMonth);
    const totalPaidForMonth = (monthPays || []).reduce(
      (sum: number, p: any) => sum + Number(p.amount || 0),
      0
    );
    if (totalPaidForMonth >= Number(tenantRow.rentAmount || 0)) {
      await supabaseAdmin.from("tenants").update({ rentStatus: "Paid" }).eq("id", tenantRow.id);
    }
  }
  return payment;
}

function isRealIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * After a payment is changed or removed, brings the tenant's stored rentStatus back in line
 * with what they have paid for the current calendar month. Dues on screen are worked out from
 * the payments themselves; this only keeps the stored flag (used by the AI assistant) honest.
 */
async function refreshTenantRentStatus(tenantId: unknown) {
  const id = Number(tenantId);
  if (!id) return;
  try {
    const { data: t } = await supabaseAdmin
      .from("tenants")
      .select("id, status, rentAmount, rentStatus")
      .eq("id", id)
      .maybeSingle();
    if (!t || t.status === "Left") return;
    const month = indiaMonth();
    const { data: pays } = await supabaseAdmin
      .from("payments")
      .select("amount, type")
      .eq("tenantId", id)
      .eq("billing_month", month);
    const paid = (pays || [])
      .filter((p: any) => (p.type || "Rent") === "Rent")
      .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);
    const rent = Number(t.rentAmount || 0);
    const next = rent > 0 && paid >= rent ? "Paid" : "Pending";
    if (t.rentStatus !== next && !(next === "Pending" && t.rentStatus === "Overdue")) {
      await supabaseAdmin.from("tenants").update({ rentStatus: next }).eq("id", id);
    }
  } catch (e) {
    console.error("refreshTenantRentStatus failed", e);
  }
}

const CLAIM_PUBLIC_FIELDS =
  "id, tenant_id, tenant_name, room_number, amount, billing_month, method, utr, status, reject_reason, payment_id, created_at, reviewed_at";

function routePath(url: URL): string {
  const idx = url.pathname.indexOf("/pg-api");
  if (idx >= 0) {
    const rest = url.pathname.slice(idx + "/pg-api".length);
    return rest || "/";
  }
  return url.pathname || "/";
}

/** The table names asked for in GET /admin/tables?names=a,b,c (no duplicates). */
function tableNamesParam(url: URL): string[] {
  const raw = (url.searchParams.get("names") || "").split(",").map((n) => n.trim()).filter(Boolean);
  return [...new Set(raw)];
}

/** The payment company in use, or null while payments are off. */
function paymentGateway(): Gateway | null {
  try {
    return gatewayFrom((name) => Deno.env.get(name));
  } catch (e) {
    console.error("Payments are not set up:", e);
    throw new HttpError("Payments aren't ready yet. Try again later.", 503);
  }
}

/** What every screen may know about the signed-in person's PG. */
async function pgSummary() {
  const [{ data, error }, s] = await Promise.all([
    rootDb.from("pgs").select("public_code, plan_status, paid_until").eq("id", currentPg()).single(),
    getSettings(),
  ]);
  if (error) throw new HttpError("Could not read the PG. Try again.", 500);
  return {
    id: currentPg(),
    name: s.pgName,
    address: s.address,
    managerName: s.managerName,
    managerPhone: s.managerPhone,
    publicCode: data.public_code,
    planStatus: data.plan_status,
    paidUntil: data.paid_until,
  };
}

/** The payment company this person pays through, or null if they don't have to pay. */
const gatewayFor = (caller: { email: string | null }) =>
  paysHere((name) => Deno.env.get(name), caller.email) ? paymentGateway() : null;

/** What a new owner has to pay, if anything. Null while payments are off. */
async function signupBilling(caller: { workosUserId: string; email: string | null }) {
  if (!gatewayFor(caller)) return null;
  return { paidPlan: (await unusedPayment(rootDb, caller.workosUserId))?.plan || null };
}

function newPublicCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
}

/** The PG a public form link belongs to, from the code in that link. */
async function enterPgByCode(code: unknown): Promise<void> {
  const clean = String(code || "").trim().toLowerCase();
  if (!/^[a-z0-9]{10}$/.test(clean)) {
    throw new HttpError("This link is incomplete. Ask your PG office to send it again.", 400);
  }
  const { data, error } = await rootDb.from("pgs").select("id").eq("public_code", clean).maybeSingle();
  if (error) throw new HttpError("Could not open the form. Try again.", 503);
  if (!data) throw new HttpError("This link doesn't match any PG. Ask your PG office to send it again.", 404);
  enterPg(data.id);
}

/** The PG a tenant's own form link belongs to. Returns false when the link is no longer valid. */
async function enterPgByToken(table: "tenants" | "invitations", token: string): Promise<boolean> {
  const column = table === "tenants" ? "application_token" : "token";
  const { data, error } = await rootDb.from(table).select("pg_id").eq(column, token).maybeSingle();
  if (error) throw new HttpError("Could not open the link. Try again.", 503);
  if (!data) return false;
  enterPg(data.pg_id);
  return true;
}

function roomTypesFrom(raw: unknown): RoomType[] {
  try {
    return parseRoomTypes(raw);
  } catch (e) {
    throw new HttpError((e as Error).message, 400);
  }
}

function amountFrom(raw: unknown, label: string): number {
  const v = raw === undefined || raw === null || raw === "" ? 0 : Number(raw);
  if (!Number.isFinite(v) || v < 0 || v > 10_000_000) throw new HttpError(`Check the ${label}.`, 400);
  return v;
}

/** The PG details an owner types when starting and later in Settings. */
function pgDetailsFrom(body: Record<string, any>) {
  const pgName = String(body.pgName || "").trim();
  if (!pgName || pgName.length > 120) throw new HttpError("Enter your PG's name.", 400);
  const managerPhone = String(body.managerPhone || "").trim();
  if (managerPhone && !mobileKey(managerPhone)) throw new HttpError("Enter a 10-digit mobile number.", 400);
  return {
    pgName,
    address: String(body.address || "").trim().slice(0, 400),
    managerName: String(body.managerName || "").trim().slice(0, 120),
    managerPhone: managerPhone ? mobileKey(managerPhone) : "",
    room_types: roomTypesFrom(body.room_types),
    geyser_charge: amountFrom(body.geyser_charge, "geyser charge"),
    default_deposit: amountFrom(body.default_deposit, "deposit amount"),
    rent_due_rule: body.rent_due_rule === "first" ? "first" : "joining",
  };
}

/** One room as typed by the owner. The type decides the beds; the rent comes from the type. */
function roomRowFrom(raw: any, settings: PgSettings) {
  const number = String(raw?.number || "").trim();
  if (!number || number.length > 30) {
    throw new HttpError("Give each room a number or name of up to 30 letters.", 400);
  }
  const type = findRoomType(settings.room_types, raw?.type);
  if (!type) throw new HttpError(`Choose a room type for room ${number}.`, 400);
  return {
    number,
    type: type.name,
    capacity: type.beds,
    price: type.bedRent,
    floor: String(raw?.floor ?? "").trim().slice(0, 40) || null,
    status: "Available",
    current_occupancy: 0,
  };
}

/** The months from one to the other, both included. */
function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  while (out.length < 24) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    if (key > to) break;
    out.push(key);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

async function handleRequest(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const path = routePath(url);
  const method = req.method.toUpperCase();

  try {
    // The payment company tells us about a payment. Its signature is the only proof we accept.
    if (method === "POST" && path === "/billing/webhook") {
      const gateway = paymentGateway();
      if (!gateway) throw new HttpError("Not found.", 404);
      let news;
      try {
        news = await gateway.readWebhook(await req.text(), req.headers);
      } catch (e) {
        console.error("Payment message refused:", e);
        throw new HttpError("Refused.", 400);
      }
      if (news) await record(rootDb, gateway, news);
      return json({ ok: true });
    }

    // Public: preview an invitation by token (no bulk listing)
    if (method === "GET" && path === "/invite-preview") {
      const token = url.searchParams.get("token")?.trim();
      if (!token) throw new HttpError("Missing invitation token.", 400);

      if (!(await enterPgByToken("invitations", token))) return json({ found: false }, 404);
      const { pgName } = await getSettings();
      const { data, error } = await supabaseAdmin
        .from("invitations")
        .select("id, tenant_name, tenant_email, is_accepted, expires_at")
        .eq("token", token)
        .maybeSingle();

      if (error) throw new HttpError(error.message, 500);
      if (!data) return json({ found: false }, 404);

      const expired = new Date(data.expires_at).getTime() < Date.now();
      return json({
        found: true,
        is_accepted: data.is_accepted,
        expired,
        pgName,
        tenant_name: data.tenant_name,
        tenant_email_masked: maskEmail(data.tenant_email),
        expires_at: data.expires_at,
      });
    }

    // Public: which PG a form link is for, so the form can show its name.
    if (method === "GET" && path === "/pg-name") {
      const token = url.searchParams.get("token")?.trim();
      if (token) {
        if (!(await enterPgByToken("tenants", token))) return json({ found: false }, 404);
      } else {
        await enterPgByCode(url.searchParams.get("pg"));
      }
      return json({ found: true, pgName: (await getSettings()).pgName });
    }

    // Public: load prefilled application form.
    // - With the owner's per-tenant link (token): full details, so the tenant can review and edit them.
    // - With room + 10-digit phone: only the name, so the tenant can confirm it is their record.
    //   Nothing else is returned, because anyone who knows a room and a mobile could ask.
    if (method === "GET" && path === "/application-form") {
      const token = url.searchParams.get("token")?.trim();
      const room = url.searchParams.get("room")?.trim();
      const phoneDigits = mobileKey(url.searchParams.get("phone"));

      if (token) {
        if (!(await enterPgByToken("tenants", token))) return json({ found: false }, 404);
        const { data, error } = await supabaseAdmin
          .from("tenants")
          .select(
            "id, name, roomNumber, phone, email, father_name, home_address, address, office_name, office_address, emergency_name, emergency_phone, photo, id_type_1, id_file_1, id_type_2, id_file_2, application_token, application_submitted_at, application_status"
          )
          .eq("application_token", token)
          .neq("status", "Left")
          .maybeSingle();
        if (error) throw new HttpError(error.message, 500);
        if (!data) return json({ found: false }, 404);
        return json({ found: true, access: "full", tenant: (await withFileLinks([data as any]))[0] });
      }

      if (room && phoneDigits.length === 10) {
        await enterPgByCode(url.searchParams.get("pg"));
        const matched = await findTenantByRoomAndPhone(room, phoneDigits);
        if (!matched) return json({ found: false }, 404);
        return json({
          found: true,
          access: "limited",
          tenant: {
            name: matched.name,
            roomNumber: matched.roomNumber,
            phone: phoneDigits,
          },
        });
      }

      throw new HttpError("Provide an application token or both room number and 10-digit phone.", 400);
    }

    // Same response for every address. No code, tenant data or session is returned.
    if (method === "POST" && path === "/resident-login") {
      const body = await parseJson(req);
      const email = String(body.email || "").trim().toLowerCase();
      const { data } = email
        ? await rootDb.from("tenants").select("pg_id").eq("email", email)
            .neq("status", "Left").is("workos_user_id", null).order("id").limit(1).maybeSingle()
        : { data: null };
      if (data) {
        enterPg(data.pg_id);
        await prepareResident(email);
      }
      return json({ ok: true });
    }

    // Public: submit the tenant KYC/application form (or a new applicant's form).
    // - With the owner's link (token): may update every field.
    // - Matched by room + phone with no token: only fills details that are still blank, so nobody
    //   who merely knows a room and a mobile can change a resident's existing details.
    // - No match: creates a new pending application.
    if (method === "POST" && path === "/application-form") {
      const body = await parseJson(req);
      const token = typeof body.token === "string" ? body.token.trim() : "";
      if (token) {
        if (!(await enterPgByToken("tenants", token))) {
          throw new HttpError("This form link is no longer valid. Ask the PG office for a new one.", 404);
        }
      } else {
        await enterPgByCode(body.pg);
      }
      const input = {
        name: String(body.name || "").trim().toUpperCase(),
        father_name: String(body.fatherName || "").trim().toUpperCase(),
        home_address: String(body.homeAddress || "").trim(),
        phone: mobileKey(body.phone),
        email: typeof body.email === "string" ? body.email.toLowerCase().trim() : "",
        office_name: String(body.officeName || "").trim(),
        office_address: String(body.officeAddress || "").trim(),
        emergency_name: String(body.emergencyName || "").trim().toUpperCase(),
        emergency_phone: String(body.emergencyPhone || "").replace(/\D/g, "").slice(-10),
        photo:
          typeof body.photo === "string" && body.photo.startsWith("data:image") ? body.photo : "",
        id_type_1: body.idType1 ? String(body.idType1) : "",
        id_file_1:
          typeof body.idFile1 === "string" && body.idFile1.startsWith("data:") ? body.idFile1 : "",
        id_type_2: body.idType2 ? String(body.idType2) : "",
        id_file_2:
          typeof body.idFile2 === "string" && body.idFile2.startsWith("data:") ? body.idFile2 : "",
      };
      const roomNumber = body.roomNumber ? String(body.roomNumber).trim() : "";

      if (!/^\d{10}$/.test(input.phone)) {
        throw new HttpError("Mobile number must be exactly 10 digits.", 400);
      }
      if (input.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) {
        throw new HttpError("Enter a valid email for your sign-in codes.", 400);
      }
      if (await isReservedEmail(input.email)) {
        throw new HttpError("The PG office uses this email. Enter your own.", 403);
      }

      let existing: any = null;
      let access: "full" | "limited" | "new" = "new";
      if (token) {
        const { data } = await supabaseAdmin
          .from("tenants")
          .select("*")
          .eq("application_token", token)
          .neq("status", "Left")
          .maybeSingle();
        if (!data) {
          throw new HttpError("This form link is no longer valid. Ask the PG office for a new one.", 404);
        }
        existing = data;
        access = "full";
        if (mobileKey(existing.phone) && mobileKey(existing.phone) !== input.phone) {
          throw new HttpError("Ask the office to update your mobile number before submitting.", 409);
        }
        if (!mobileKey(existing.phone) && (await currentMobileMatches(input.phone)).some(row => row.id !== existing.id)) {
          throw new HttpError("Please confirm your registered mobile with the office.", 409);
        }
      } else {
        existing = await findTenantByRoomAndPhone(roomNumber, input.phone);
        if (existing) access = "limited";
        if (existing && !existing.email) {
          throw new HttpError("Ask the office for your personal KYC link to register your email.", 409);
        }
      }

      if (existing && (access === "limited" || existing.workos_user_id) &&
          String(existing.email || "").trim().toLowerCase() !== input.email) {
        throw new HttpError("Use your registered email or ask the office for help with your KYC link.", 400);
      }

      if (!existing || existing.email !== input.email) {
        await checkNewLoginEmail(input.email, existing ? Number(existing.id) : undefined);
      }
      // Work out the values the record will hold after this submission.
      const blank = (v: unknown) => v === null || v === undefined || String(v).trim() === "";
      const pick = (field: keyof typeof input, current: unknown) => {
        const incoming = input[field];
        if (access === "limited") return blank(current) ? incoming || null : current;
        return incoming || (blank(current) ? null : current);
      };

      const next: Record<string, any> = {};
      if (access === "full" || access === "new") {
        next.name = input.name;
        next.phone = input.phone;
        next.father_name = input.father_name;
        next.home_address = input.home_address;
        next.address = input.home_address;
        next.emergency_name = input.emergency_name;
        next.emergency_phone = input.emergency_phone;
        next.email = input.email || existing?.email || "";
        next.office_name = input.office_name || existing?.office_name || null;
        next.office_address = input.office_address || existing?.office_address || null;
        next.photo = input.photo || existing?.photo || null;
        next.id_file_1 = input.id_file_1 || existing?.id_file_1 || null;
        next.id_type_1 = input.id_file_1 ? input.id_type_1 || null : existing?.id_type_1 || input.id_type_1 || null;
        next.id_file_2 = input.id_file_2 || existing?.id_file_2 || null;
        next.id_type_2 = input.id_file_2 ? input.id_type_2 || null : existing?.id_type_2 || null;
      } else {
        next.father_name = pick("father_name", existing.father_name);
        next.home_address = pick("home_address", existing.home_address);
        if (blank(existing.address)) next.address = next.home_address;
        next.email = input.email;
        next.office_name = pick("office_name", existing.office_name);
        next.office_address = pick("office_address", existing.office_address);
        next.emergency_name = pick("emergency_name", existing.emergency_name);
        next.emergency_phone = pick("emergency_phone", existing.emergency_phone);
        next.photo = pick("photo", existing.photo);
        next.id_file_1 = pick("id_file_1", existing.id_file_1);
        if (blank(existing.id_file_1) && input.id_file_1) next.id_type_1 = input.id_type_1 || null;
        next.id_file_2 = pick("id_file_2", existing.id_file_2);
        if (blank(existing.id_file_2) && input.id_file_2) next.id_type_2 = input.id_type_2 || null;
      }

      const finalName = next.name ?? existing?.name;
      const finalPhone = String(next.phone ?? existing?.phone ?? "").replace(/\D/g, "").slice(-10);
      const finalGuardianPhone = String(next.emergency_phone || "").replace(/\D/g, "");

      if (blank(finalName) || blank(next.father_name) || blank(next.home_address)) {
        throw new HttpError("Name, father's name, and permanent address are required.", 400);
      }
      if (blank(next.emergency_name)) {
        throw new HttpError("Parent / guardian name is required.", 400);
      }
      if (!/^\d{10}$/.test(finalGuardianPhone)) {
        throw new HttpError("Parent / guardian mobile number must be exactly 10 digits.", 400);
      }
      if (finalGuardianPhone === finalPhone) {
        throw new HttpError("Parent / guardian mobile must be different from the applicant's mobile.", 400);
      }
      if (blank(next.photo)) {
        throw new HttpError("Profile photo is required.", 400);
      }
      if (blank(next.id_file_1) && blank(next.id_file_2)) {
        throw new HttpError("Upload at least one ID document (POI or POR).", 400);
      }

      const nowIso = new Date().toISOString();
      next.application_submitted_at = nowIso;
      const newFiles = await storeTenantFiles(next);

      if (existing) {
        let update = supabaseAdmin.from("tenants").update(next)
          .eq("id", existing.id).neq("status", "Left");
        for (const field of ["phone", "email", "roomNumber", "application_submitted_at"]) {
          update = existing[field] == null ? update.is(field, null) : update.eq(field, existing[field]);
        }
        if (token) update = update.eq("application_token", token);
        const { data: updated, error: updErr } = await update
          .select("id, name, roomNumber, application_status, application_submitted_at")
          .maybeSingle();
        if (updErr || !updated) {
          await removeTenantFiles(newFiles);
          throw new HttpError("Could not save KYC. Refresh and confirm your details.", 409);
        }
        await removeTenantFiles(TENANT_HEAVY_COLUMNS.filter((c) => existing[c] !== next[c]).map((c) => existing[c]));
        await prepareResident(input.email);
        return json({ ok: true, mode: "updated", access, tenant: updated });
      }

      const newToken = generateInviteToken().slice(0, 24);
      const { data: inserted, error: insErr } = await supabaseAdmin
        .from("tenants")
        .insert({
          ...next,
          roomNumber: roomNumber || null,
          rentAmount: 0,
          rentStatus: "Pending",
          status: "Notice Period",
          application_status: "pending",
          application_token: newToken,
          joinDate: indiaToday(),
        })
        .select("id, name, roomNumber, application_status, application_submitted_at")
        .single();
      if (insErr) {
        await removeTenantFiles(newFiles);
        throw new HttpError(insErr.message, 500);
      }
      await prepareResident(input.email);
      return json({ ok: true, mode: "created", access, tenant: inserted }, 201);
    }

    // All remaining routes require a cryptographically verified WorkOS JWT
    const caller = await authenticateRequest(req);

    // Caretaker logins are view-only: allow /me and reading the four tables the
    // caretaker screen needs. Everything else, including every write, is refused here.
    if (caller.role === "caretaker") {
      const tableName = url.searchParams.get("name") || "";
      const allowed =
        (method === "GET" && path === "/me") ||
        (method === "GET" && path === "/admin/table" && CARETAKER_TABLES.has(tableName)) ||
        (method === "GET" &&
          path === "/admin/tables" &&
          tableNamesParam(url).every((n) => CARETAKER_TABLES.has(n)));
      if (!allowed) {
        throw new HttpError("This is a view-only login. It can't change anything.", 403);
      }
    }

    if (method === "GET" && path === "/me") {
      const tenant =
        caller.role === "tenant" ? await findCallerTenant(caller) : null;
      return json({
        workosUserId: caller.workosUserId,
        email: caller.email,
        role: caller.role,
        tenant,
        canStartPg: caller.canStartPg,
        billing: caller.role === "none" ? await signupBilling(caller) : null,
        pg: caller.role === "none" ? null : await pgSummary(),
      });
    }

    if (method === "POST" && (path === "/billing/order" || path === "/billing/check")) {
      if (!caller.canStartPg) throw new HttpError("This login can't start a PG.", 409);
      const gateway = gatewayFor(caller);
      if (!gateway) throw new HttpError("No payment is needed.", 409);
      if (path === "/billing/check") {
        return json({ paidPlan: (await checkOrders(rootDb, gateway, caller.workosUserId))?.plan || null });
      }
      const { plan } = await parseJson(req);
      return json(await startOrder(rootDb, gateway, { id: caller.workosUserId, email: caller.email }, plan), 201);
    }

    // A new owner starts their PG. The login becomes its owner. When payments are on, a payment
    // that the payment company has confirmed has to come first.
    if (method === "POST" && path === "/signup") {
      if (caller.role === "owner" || caller.role === "caretaker") {
        throw new HttpError("This login already runs a PG.", 409);
      }
      if (!caller.canStartPg) {
        throw new HttpError("This email is a resident's login in a PG. Use another email for your own PG.", 409);
      }
      const details = pgDetailsFrom(await parseJson(req));
      const owner = { p_code: newPublicCode(), p_user: caller.workosUserId, p_email: caller.email, p_settings: details };
      const mustPay = Boolean(gatewayFor(caller));
      const payment = mustPay ? await unusedPayment(rootDb, caller.workosUserId) : null;
      if (mustPay && !payment) throw new HttpError("Pay for your plan first, then create your PG.", 402);
      const { error } = payment
        ? await rootDb.rpc("open_paid_pg", { p_order: payment.id, ...owner })
        : await rootDb.rpc("create_pg", owner);
      if (error) {
        if (error.code === "23505") throw new HttpError("This login already runs a PG. Refresh the page.", 409);
        console.error("create_pg failed:", error);
        throw new HttpError("Could not create the PG. Try again.", 500);
      }
      return json({ ok: true }, 201);
    }

    if (caller.role === "none" && !path.startsWith("/admin") && path !== "/accept-invite" && path !== "/my/dashboard") {
      throw new HttpError("Ask your PG office to add this email, then sign in again.", 403);
    }

    // Several tables in one call, so the app's first screen needs one request
    // instead of eight. Each table goes through GET /admin/table, with the same
    // checks, so this adds no new way to read anything.
    if (method === "GET" && path === "/admin/tables") {
      const names = tableNamesParam(url);
      if (names.length === 0 || names.length > 12) {
        throw new HttpError("Ask for between 1 and 12 tables.", 400);
      }
      const liteNames = new Set(
        (url.searchParams.get("lite") || "").split(",").map((n) => n.trim()).filter(Boolean)
      );
      const data: Record<string, unknown> = {};
      const errors: Record<string, string> = {};
      await Promise.all(
        names.map(async (name) => {
          const sub = new URL(req.url);
          sub.pathname = sub.pathname.replace(/\/admin\/tables$/, "/admin/table");
          sub.search = "";
          sub.searchParams.set("name", name);
          if (liteNames.has(name)) sub.searchParams.set("lite", "1");
          const res = await runInScope(() =>
            handleRequest(new Request(sub, { method: "GET", headers: req.headers })));
          const body = await res.json().catch(() => null);
          if (res.ok) data[name] = body?.data ?? null;
          else errors[name] = body?.error || `Request failed (${res.status})`;
        })
      );
      return json({ data, errors });
    }

    if (method === "POST" && path === "/accept-invite") {
      const body = await parseJson(req);
      const token = typeof body.token === "string" ? body.token.trim() : "";
      if (!token) throw new HttpError("Missing invitation token.", 400);

      if (caller.role === "owner") throw new HttpError("This login runs a PG. Use another email.", 403);
      if (caller.role === "none") {
        if (!(await enterPgByToken("invitations", token))) throw new HttpError("Invalid invitation link.", 404);
      }
      // A resident already in a PG only finds that PG's invitations here.
      const { data: invite, error: invErr } = await supabaseAdmin
        .from("invitations")
        .select("*")
        .eq("token", token)
        .maybeSingle();

      if (invErr) throw new HttpError(invErr.message, 500);
      if (!invite) throw new HttpError("Invalid invitation link.", 404);
      if (invite.is_accepted) {
        throw new HttpError("This invitation has already been accepted.", 409);
      }
      if (new Date(invite.expires_at).getTime() < Date.now()) {
        throw new HttpError("This invitation link has expired.", 410);
      }
      if (
        caller.email &&
        caller.email !== invite.tenant_email.toLowerCase().trim()
      ) {
        throw new HttpError(
          "Signed-in email does not match this invitation.",
          403
        );
      }

      const { error: accErr } = await supabaseAdmin
        .from("invitations")
        .update({
          is_accepted: true,
          accepted_at: new Date().toISOString(),
        })
        .eq("id", invite.id);
      if (accErr) throw new HttpError(accErr.message, 500);

      const { data: tenant, error: tenErr } = await supabaseAdmin
        .from("tenants")
        .update({
          workos_user_id: caller.workosUserId,
          status: "Active",
          application_status: "approved",
        })
        .eq("id", invite.tenant_id)
        .select("*")
        .single();

      if (tenErr) throw new HttpError(tenErr.message, 500);

      return json({ ok: true, tenant });
    }

    // Tenant portal routes
    if (method === "GET" && path === "/my/dashboard") {
      if (caller.role === "owner") {
        throw new HttpError("Use admin endpoints for owner role.", 403);
      }
      const tenant = await findCallerTenant(caller);
      if (!tenant) {
        return json({ tenant: null, payments: [], complaints: [] });
      }
      if (
        tenant.application_status === "pending" ||
        tenant.application_status === "rejected"
      ) {
        return json({
          tenant: {
            id: tenant.id,
            name: tenant.name,
            email: tenant.email,
            application_status: tenant.application_status,
          },
          payments: [],
          complaints: [],
        });
      }

      // Same monthly charges the owner's screens use, so both show the same dues.
      try {
        await ensureMonthlySnapshots();
      } catch (e) {
        console.error("Monthly snapshot check failed:", e);
      }
      const thisMonth = indiaMonth();

      const [paymentsRes, complaintsRes, claimsRes, historyRes, billedRes, invoicesRes] = await Promise.all([
        supabaseAdmin
          .from("payments")
          .select("*")
          .eq("tenantId", tenant.id)
          .order("date", { ascending: false }),
        supabaseAdmin
          .from("complaints")
          .select("*")
          .eq("tenantId", tenant.id)
          .order("created_at", { ascending: false }),
        supabaseAdmin
          .from("payment_claims")
          .select(CLAIM_PUBLIC_FIELDS)
          .eq("tenant_id", tenant.id)
          .order("created_at", { ascending: false })
          .limit(20),
        supabaseAdmin
          .from("room_history")
          .select("tenant_id, billing_month, event_type, monthly_rent, waived_rent")
          .eq("tenant_id", tenant.id),
        supabaseAdmin
          .from("room_history")
          .select("id")
          .eq("billing_month", thisMonth)
          .limit(1),
        supabaseAdmin
          .from("invoices")
          .select("*")
          .eq("tenant_id", tenant.id)
          .eq("status", "issued")
          .order("id", { ascending: false }),
      ]);
      // Without these the total would be wrong, so show an error instead of a wrong amount.
      const duesErr = paymentsRes.error || historyRes.error || billedRes.error;
      if (duesErr) throw new HttpError(duesErr.message, 500);

      return json({
        tenant,
        roomHistory: historyRes.data || [],
        monthBilled: (billedRes.data || []).length > 0,
        payments: paymentsRes.data || [],
        complaints: complaintsRes.data || [],
        claims: claimsRes.data || [],
        invoices: invoicesRes.data || [],
      });
    }

    // A tenant reports a payment. It becomes a claim for the owner to check, not a payment.
    if (method === "POST" && path === "/my/payments") {
      const tenant = await findCallerTenant(caller);
      if (!tenant || tenant.application_status === "pending" || tenant.application_status === "rejected") {
        throw new HttpError("Approved tenant account required.", 403);
      }
      const body = await parseJson(req);
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new HttpError("Payment amount must be a positive number.", 400);
      }
      const methodVal = ["UPI", "Cash", "Bank Transfer", "Card"].includes(String(body.method || ""))
        ? String(body.method)
        : "UPI";
      const billingMonth =
        typeof body.billingMonth === "string" && /^\d{4}-\d{2}$/.test(body.billingMonth.trim())
          ? body.billingMonth.trim()
          : indiaMonth();
      const utr = String(body.utr || "").trim().slice(0, 64) || null;
      const screenshot = typeof body.screenshot === "string" ? body.screenshot : "";


      const { count: pendingCount } = await supabaseAdmin
        .from("payment_claims")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenant.id)
        .eq("status", "pending");
      if ((pendingCount || 0) >= 5) {
        throw new HttpError("You already have 5 payments waiting for the owner's check.", 429);
      }

      const screenshotPath = screenshot ? await uploadPaymentScreenshot(tenant.id, screenshot) : null;

      const { data, error } = await supabaseAdmin
        .from("payment_claims")
        .insert({
          tenant_id: tenant.id,
          tenant_name: tenant.name,
          room_number: tenant.roomNumber || null,
          amount,
          billing_month: billingMonth,
          method: methodVal,
          utr,
          screenshot_path: screenshotPath,
          status: "pending",
        })
        .select(CLAIM_PUBLIC_FIELDS)
        .single();

      if (error) throw new HttpError(error.message, 500);
      return json({ claim: data }, 201);
    }

    if (method === "POST" && path === "/my/complaints") {
      const tenant = await findCallerTenant(caller);
      if (!tenant || tenant.application_status === "pending" || tenant.application_status === "rejected") {
        throw new HttpError("Approved tenant account required.", 403);
      }
      const body = await parseJson(req);
      const title = String(body.title || "").trim();
      const description = String(body.description || "").trim();
      const priority = ["Low", "Medium", "High"].includes(String(body.priority))
        ? String(body.priority)
        : "Medium";

      if (!title || !description) {
        throw new HttpError("Title and description are required.", 400);
      }

      const { data, error } = await supabaseAdmin
        .from("complaints")
        .insert({
          tenantId: tenant.id,
          tenantName: tenant.name,
          title,
          description,
          priority,
          status: "Pending",
          date: indiaToday(),
          })
        .select("*")
        .single();

      if (error) throw new HttpError(error.message, 500);
      return json({ complaint: data }, 201);
    }

    // All /admin/* routes require verified owner role (a caretaker only reaches
    // here for the reads allowed by the caretaker gate above).
    if (path.startsWith("/admin")) {
      if (caller.role !== "owner" && caller.role !== "caretaker") {
        throw new HttpError("Sign in with the owner's login.", 403);
      }

      if (method === "GET" && path === "/admin/table") {
        const name = url.searchParams.get("name") || "";
        if (name === "tenants" || name === "room_history") {
          try {
            await ensureMonthlySnapshots();
          } catch (e) {
            console.error("Monthly snapshot check failed:", e);
          }
        }
        if (name === "rooms") {
          const { data, error } = await supabaseAdmin
            .from("rooms")
            .select("*")
            .order("id", { ascending: true });
          if (error) throw new HttpError(error.message, 500);
          return json({ data: data || [] });
        }
        // lite=1 leaves out the photo and the ID scans (nearly all of the table's
        // size) and only says whether each one exists; the app loads them when a
        // profile or the tenants list needs them.
        const lite = url.searchParams.get("lite") === "1";
        if (name === "tenants") {
          const data = await readAll(() => supabaseAdmin
            .from("tenants")
            .select(lite ? TENANT_LIST_COLUMNS : "*")
            .or("application_status.is.null,application_status.neq.pending"));
          const rows = lite ? await withHeavyFlags(data) : data;
          return json({ data: caller.role === "caretaker" ? rows.map(caretakerTenantRow) : rows });
        }
        if (name === "applications") {
          const { data, error } = await supabaseAdmin
            .from("tenants")
            .select(lite ? TENANT_LIST_COLUMNS : "*")
            .order("application_submitted_at", { ascending: false, nullsFirst: false })
            .order("created_at", { ascending: false });
          if (error) throw new HttpError(error.message, 500);
          return json({ data: lite ? await withHeavyFlags(data || []) : data || [] });
        }
        if (name === "payments") {
          return json({ data: await readAll(() => supabaseAdmin.from("payments").select("*")) });
        }
        if (name === "expenses") {
          return json({ data: await readAll(() => supabaseAdmin.from("expenses").select("*")) });
        }
        if (name === "complaints") {
          const [compRes, tenRes] = await Promise.all([
            supabaseAdmin
              .from("complaints")
              .select("*")
              .order("created_at", { ascending: false }),
            supabaseAdmin.from("tenants").select("id, name"),
          ]);
          if (compRes.error) throw new HttpError(compRes.error.message, 500);
          const tenantMap = new Map(
            (tenRes.data || []).map((t: any) => [t.id, t.name])
          );
          const enriched = (compRes.data || []).map((c: any) => ({
            ...c,
            tenantName: tenantMap.get(c.tenantId) || c.tenantName || "Unknown Tenant",
          }));
          return json({ data: enriched });
        }
        if (name === "settings") {
          return json({ data: await getSettings() });
        }
        if (name === "payment_claims") {
          const { data, error } = await supabaseAdmin
            .from("payment_claims")
            .select(CLAIM_PUBLIC_FIELDS + ", screenshot_path")
            .order("created_at", { ascending: false })
            .limit(500);
          if (error) throw new HttpError(error.message, 500);
          return json({ data: data || [] });
        }
        if (name === "room_history") {
          const rows = await readAll(() => supabaseAdmin.from("room_history").select("*"));
          rows.sort((a, b) =>
            String(b.billing_month || "").localeCompare(String(a.billing_month || "")) || Number(b.id) - Number(a.id));
          return json({ data: rows });
        }
        if (name === "invoices") {
          const rows = await readAll(() => supabaseAdmin.from("invoices").select("*"));
          return json({ data: rows.reverse() });
        }
        throw new HttpError(`Unsupported table: ${name}`, 400);
      }

      const roomHistoryMatch = path.match(/^\/admin\/rooms\/([^/]+)\/history$/);
      if (method === "GET" && roomHistoryMatch) {
        const roomNumber = decodeURIComponent(roomHistoryMatch[1]).trim();
        // Quoted, because owners can use commas, dots and brackets in a room name.
        const quoted = `"${roomNumber.replace(/[\\"]/g, "\\$&")}"`;
        const [histRes, tenRes, payRes] = await Promise.all([
          supabaseAdmin
            .from("room_history")
            .select("*")
            .or(["room_number", "from_room", "to_room"].map((c) => `${c}.eq.${quoted}`).join(","))
            .order("billing_month", { ascending: false })
            .order("id", { ascending: false }),
          supabaseAdmin
            .from("tenants")
            .select("*")
            .eq("roomNumber", roomNumber)
            .order("status", { ascending: true })
            .order("name", { ascending: true }),
          supabaseAdmin
            .from("payments")
            .select("*")
            .eq("room_number", roomNumber)
            .order("billing_month", { ascending: false })
            .order("date", { ascending: false }),
        ]);
        if (histRes.error) throw new HttpError(histRes.error.message, 500);
        if (tenRes.error) throw new HttpError(tenRes.error.message, 500);
        if (payRes.error) throw new HttpError(payRes.error.message, 500);
        return json({
          history: histRes.data || [],
          tenants: tenRes.data || [],
          payments: payRes.data || [],
        });
      }

      // One room, or many at once. Either all of them are saved or none.
      if (method === "POST" && (path === "/admin/rooms" || path === "/admin/rooms/bulk")) {
        const body = await parseJson(req);
        const raw = path === "/admin/rooms" ? [body] : body.rooms;
        if (!Array.isArray(raw) || raw.length === 0) throw new HttpError("Add at least one room.", 400);
        if (raw.length > 200) throw new HttpError("Add up to 200 rooms at a time.", 400);
        const settings = await getSettings();
        const rows = raw.map((r) => roomRowFrom(r, settings));
        const { data: taken, error: takenErr } = await supabaseAdmin.from("rooms").select("number");
        if (takenErr) throw new HttpError(takenErr.message, 500);
        const have = new Set((taken || []).map((r: any) => r.number.toLowerCase()));
        for (const r of rows) {
          if (have.has(r.number.toLowerCase())) throw new HttpError(`Room ${r.number} is already added.`, 409);
          have.add(r.number.toLowerCase());
        }
        const { data, error } = await supabaseAdmin.from("rooms").insert(rows).select("*");
        if (error) {
          throw new HttpError(error.code === "23505" ? "One of these rooms is already added." : error.message,
            error.code === "23505" ? 409 : 500);
        }
        return json(path === "/admin/rooms" ? { room: data[0] } : { rooms: data }, 201);
      }

      const roomMatch = path.match(/^\/admin\/rooms\/(\d+)$/);
      if (roomMatch) {
        const id = Number(roomMatch[1]);
        if (method === "PATCH") {
          const body = await parseJson(req);
          const { data: room, error: roomErr } = await supabaseAdmin.from("rooms").select("*").eq("id", id).maybeSingle();
          if (roomErr) throw new HttpError(roomErr.message, 500);
          if (!room) throw new HttpError("Room not found.", 404);
          const updates: Record<string, unknown> = {};
          if (body.status !== undefined) {
            if (!["Available", "Maintenance"].includes(body.status)) throw new HttpError("Unknown room status.", 400);
            if (Number(room.current_occupancy) > 0) throw new HttpError(`Room ${room.number} has tenants in it.`, 409);
            updates.status = body.status;
          }
          if (body.type !== undefined && body.type !== room.type) {
            const type = findRoomType((await getSettings()).room_types, body.type);
            if (!type) throw new HttpError("Choose one of your room types.", 400);
            if (Number(room.current_occupancy) > 0) {
              throw new HttpError(`Move the tenants out of room ${room.number} before changing its type.`, 409);
            }
            Object.assign(updates, { type: type.name, capacity: type.beds, price: type.bedRent });
          }
          if (body.floor !== undefined) updates.floor = String(body.floor ?? "").trim().slice(0, 40) || null;
          if (Object.keys(updates).length === 0) return json({ room });

          const { data, error } = await supabaseAdmin
            .from("rooms")
            .update(updates)
            .eq("id", id)
            .select("*")
            .maybeSingle();
          if (error) throw new HttpError(error.message, 500);
          if (!data) throw new HttpError("Room not found.", 404);
          return json({ room: data });
        }
        if (method === "DELETE") {
          const { data: room, error: fetchErr } = await supabaseAdmin
            .from("rooms")
            .select("*")
            .eq("id", id)
            .maybeSingle();
          if (fetchErr) throw new HttpError(fetchErr.message, 500);
          if (!room) throw new HttpError("Room not found.", 404);

          const { data: activeOccupants } = await supabaseAdmin
            .from("tenants")
            .select("id, name")
            .eq("roomNumber", room.number)
            .neq("status", "Left");

          if (activeOccupants && activeOccupants.length > 0) {
            throw new HttpError(
              `Room ${room.number} still has active tenant(s). Unassign or delete them first.`,
              409
            );
          }

          const { data: deleted, error: delErr } = await supabaseAdmin
            .from("rooms")
            .delete()
            .eq("id", id)
            .select("*");
          if (delErr) throw new HttpError(delErr.message, 500);
          if (!deleted || deleted.length === 0) {
            throw new HttpError("Room not found.", 404);
          }
          return json({ deleted: deleted[0] });
        }
      }

      if (method === "POST" && path === "/admin/tenants") {
        const body = await parseJson(req);
        const name = String(body.name || "").trim();
        const email = String(body.email || "").toLowerCase().trim();
        const phone = await ownerMobile(body.phone);
        const roomNumber = body.roomNumber ? String(body.roomNumber).trim() : null;
        const createRoom = await getRoomByNumber(roomNumber);
        const settings = await getSettings();
        const occupancy: Occupancy = canTakeWhole(findRoomType(settings.room_types, createRoom?.type))
          ? parseOccupancy(body.occupancy) : "bed";
        const usesGeyser = Boolean(body.uses_geyser);
        const rentOverride =
          body.rent_override !== undefined && body.rent_override !== null && body.rent_override !== ""
            ? Number(body.rent_override)
            : null;
        if (rentOverride !== null && (!Number.isFinite(rentOverride) || rentOverride < 0)) {
          throw new HttpError("Custom rent must be a number.", 400);
        }
        await assertRoomFits(roomNumber, null, occupancy);
        const usesRentRules =
          body.occupancy !== undefined || body.uses_geyser !== undefined || body.rent_override !== undefined;
        const rentAmount = usesRentRules
          ? (await resolveTenantRent({ roomNumber, occupancy, uses_geyser: usesGeyser, rent_override: rentOverride })) ??
            (Number(body.rentAmount) || 0)
          : Number(body.rentAmount) || 0;
        const joinDate =
          String(body.joinDate || "").trim() ||
          indiaToday();

        if (!name) throw new HttpError("Name is required.", 400);
        if (!isRealIsoDate(joinDate)) throw new HttpError("Enter a valid joining date.", 400);
        // Someone who joined long ago is usually paid up to now, so rent counts from this month
        // unless the owner picks an earlier one.
        const joinMonth = joinDate.slice(0, 7);
        const thisMonth = indiaMonth();
        const rentFrom = joinMonth >= thisMonth ? joinMonth
          : typeof body.rentFromMonth === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(body.rentFromMonth) &&
              body.rentFromMonth >= joinMonth && body.rentFromMonth <= thisMonth
            ? body.rentFromMonth : thisMonth;
        const rentMonths = monthsBetween(rentFrom, rentFrom > thisMonth ? rentFrom : thisMonth);
        if (rentMonths[rentMonths.length - 1] < thisMonth) {
          throw new HttpError("Rent can be counted from up to 24 months back.", 400);
        }
        if (email && ((await isReservedEmail(email)) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
          throw new HttpError("Enter a valid resident email.", 400);
        }
        await checkNewLoginEmail(email);
        if (roomNumber && (!createRoom || createRoom.status !== "Available" ||
            Number(createRoom.current_occupancy) >= Number(createRoom.capacity))) {
          throw new HttpError("Room unavailable. Refresh the room list.", 409);
        }
        if (roomNumber) {
          const { count, error } = await supabaseAdmin.from("tenants")
            .select("id", { count: "exact", head: true }).eq("roomNumber", roomNumber)
            .neq("status", "Left").eq("application_status", "approved");
          if (error || count == null || count >= Number(createRoom.capacity)) {
            throw new HttpError("No confirmed vacancy. Refresh the room list.", 409);
          }
        }

        const { data: newTenant, error: tenErr } = await supabaseAdmin
          .from("tenants")
          .insert({
            ...depositFields(body, settings, joinDate),
            due_on_first: settings.rent_due_rule === "first",
            name,
            email: email || null,
            phone,
            roomNumber,
            rentAmount,
            occupancy,
            uses_geyser: usesGeyser,
            rent_override: usesRentRules ? rentOverride : rentAmount,
            joinDate,
            rentStatus: "Pending",
            status: "Active",
            application_status: "approved",
            approved_at: new Date().toISOString(),
          })
          .select("*")
          .single();

        if (tenErr) throw new HttpError(tenErr.message, 500);
        if (roomNumber) {
          await recomputeRoomOccupancy(roomNumber);
          const { error: stayErr } = await supabaseAdmin.from("room_history").insert(rentMonths.map((month) => ({
            room_number: roomNumber,
            tenant_id: newTenant.id,
            tenant_name: name,
            tenant_phone: phone || null,
            billing_month: month,
            event_type: "Stay",
            monthly_rent: rentAmount,
            notes: `Joined on ${joinDate}`,
          })));
          if (stayErr) throw new HttpError("The tenant was added, but their rent could not be started. Refresh and check.", 500);
        }
        return json({ tenant: newTenant }, 201);
      }

      const appLinkMatch = path.match(/^\/admin\/tenants\/(\d+)\/application-link$/);
      if (method === "POST" && appLinkMatch) {
        const id = Number(appLinkMatch[1]);
        const { data: existing, error: exErr } = await supabaseAdmin
          .from("tenants")
          .select("id, name, application_token")
          .eq("id", id)
          .maybeSingle();
        if (exErr) throw new HttpError(exErr.message, 500);
        if (!existing) throw new HttpError("Tenant not found.", 404);

        let token = existing.application_token;
        if (!token) {
          token = generateInviteToken().slice(0, 24);
          const { error: updErr } = await supabaseAdmin
            .from("tenants")
            .update({ application_token: token })
            .eq("id", id);
          if (updErr) throw new HttpError(updErr.message, 500);
        }
        return json({ token, tenantId: existing.id });
      }

      const moveRoomMatch = path.match(/^\/admin\/tenants\/(\d+)\/move-room$/);
      if (method === "POST" && moveRoomMatch) {
        const id = Number(moveRoomMatch[1]);
        const body = await parseJson(req);
        const toRoomNumber = String(body.toRoomNumber || "").trim();
        const effectiveMonth =
          typeof body.effectiveMonth === "string" && /^\d{4}-\d{2}$/.test(body.effectiveMonth)
            ? body.effectiveMonth
            : indiaMonth();
        const moveCurrentMonthPayments = body.moveCurrentMonthPayments !== false;
        const moveNotes = String(body.notes || "").trim();

        if (!toRoomNumber) {
          throw new HttpError("Destination room number is required.", 400);
        }

        const { data: existing, error: exErr } = await supabaseAdmin
          .from("tenants")
          .select("*")
          .eq("id", id)
          .maybeSingle();
        if (exErr) throw new HttpError(exErr.message, 500);
        if (!existing) throw new HttpError("Tenant not found.", 404);
        if (existing.status === "Left") throw new HttpError(`${existing.name} has already left.`, 400);

        const fromRoom = existing.roomNumber ? String(existing.roomNumber).trim() : null;
        if (fromRoom === toRoomNumber) {
          throw new HttpError(`Tenant is already assigned to Room ${toRoomNumber}.`, 400);
        }

        const destRoom = await getRoomByNumber(toRoomNumber);
        if (!destRoom) throw new HttpError(`Add room ${toRoomNumber} first.`, 404);
        const { room_types: roomTypes } = await getSettings();
        const nextOccupancy: Occupancy =
          canTakeWhole(findRoomType(roomTypes, destRoom.type))
            ? parseOccupancy(body.occupancy !== undefined ? body.occupancy : existing.occupancy)
            : "bed";
        const nextGeyser =
          body.uses_geyser !== undefined ? Boolean(body.uses_geyser) : Boolean(existing.uses_geyser);
        // A custom rent typed in the move dialog sticks; otherwise the rent follows the new room.
        const nextOverride =
          body.newRentAmount !== undefined && Number(body.newRentAmount) > 0 ? Number(body.newRentAmount) : null;
        await assertRoomFits(toRoomNumber, id, nextOccupancy);
        const updated = await relocateTenant(existing, toRoomNumber, {
          occupancy: nextOccupancy,
          usesGeyser: nextGeyser,
          rentOverride: nextOverride,
          effectiveMonth,
          moveCurrentMonthPayments,
          note: moveNotes || `Moved from Room ${fromRoom || "None"} to Room ${toRoomNumber}`,
        });

        // Recalculate accurate occupancy on both source and destination rooms
        await Promise.all([recomputeRoomOccupancy(fromRoom), recomputeRoomOccupancy(toRoomNumber)]);

        return json({ tenant: updated });
      }

      if (method === "POST" && path === "/admin/tenants/swap") {
        const body = await parseJson(req);
        const idA = Number(body.tenantId);
        const idB = Number(body.otherTenantId);
        if (!idA || !idB || idA === idB) throw new HttpError("Pick two different tenants to swap.", 400);
        const effectiveMonth = parseEffectiveMonth(body.effectiveMonth);
        const moveCurrentMonthPayments = body.moveCurrentMonthPayments !== false;
        const swapNotes = String(body.notes || "").trim();

        const { data: pair, error: pairErr } = await supabaseAdmin.from("tenants").select("*").in("id", [idA, idB]);
        if (pairErr) throw new HttpError(pairErr.message, 500);
        const a = (pair || []).find((t: any) => Number(t.id) === idA);
        const b = (pair || []).find((t: any) => Number(t.id) === idB);
        if (!a || !b) throw new HttpError("Tenant not found.", 404);
        for (const t of [a, b]) {
          if (t.status === "Left") throw new HttpError(`${t.name} has already left.`, 400);
          if (!t.roomNumber) throw new HttpError(`${t.name} has no room to swap.`, 400);
        }
        const roomA = String(a.roomNumber).trim();
        const roomB = String(b.roomNumber).trim();
        if (roomA === roomB) throw new HttpError(`${a.name} and ${b.name} are both in Room ${roomA}.`, 400);

        const [roomRowA, roomRowB] = await Promise.all([getRoomByNumber(roomA), getRoomByNumber(roomB)]);
        // Each keeps their own geyser and any custom rent; whole room only carries over where it is offered.
        const { room_types: roomTypes } = await getSettings();
        const occA: Occupancy = canTakeWhole(findRoomType(roomTypes, roomRowB?.type)) ? parseOccupancy(a.occupancy) : "bed";
        const occB: Occupancy = canTakeWhole(findRoomType(roomTypes, roomRowA?.type)) ? parseOccupancy(b.occupancy) : "bed";
        await assertRoomFits(roomB, [idA, idB], occA);
        await assertRoomFits(roomA, [idA, idB], occB);

        const overrideOf = (t: any) =>
          t.rent_override === null || t.rent_override === undefined ? null : Number(t.rent_override);
        const updatedA = await relocateTenant(a, roomB, {
          occupancy: occA,
          usesGeyser: Boolean(a.uses_geyser),
          rentOverride: overrideOf(a),
          effectiveMonth,
          moveCurrentMonthPayments,
          note: `Swapped rooms with ${b.name}: Room ${roomA} to Room ${roomB}${swapNotes ? `. ${swapNotes}` : ""}`,
        });
        const updatedB = await relocateTenant(b, roomA, {
          occupancy: occB,
          usesGeyser: Boolean(b.uses_geyser),
          rentOverride: overrideOf(b),
          effectiveMonth,
          moveCurrentMonthPayments,
          note: `Swapped rooms with ${a.name}: Room ${roomB} to Room ${roomA}${swapNotes ? `. ${swapNotes}` : ""}`,
        });
        await Promise.all([recomputeRoomOccupancy(roomA), recomputeRoomOccupancy(roomB)]);
        return json({ tenants: [updatedA, updatedB] });
      }

      const moveOutMatch = path.match(/^\/admin\/tenants\/(\d+)\/move-out$/);
      if (method === "POST" && moveOutMatch) {
        const id = Number(moveOutMatch[1]);
        const body = await parseJson(req);
        const leftDate =
          typeof body.leftDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.leftDate.trim())
            ? body.leftDate.trim()
            : indiaToday();
        const outNotes = String(body.notes || "").trim();

        const { data: existing, error: exErr } = await supabaseAdmin
          .from("tenants")
          .select("*")
          .eq("id", id)
          .maybeSingle();
        if (exErr) throw new HttpError(exErr.message, 500);
        if (!existing) throw new HttpError("Tenant not found.", 404);
        if (existing.status === "Left") throw new HttpError(`${existing.name} has already left.`, 400);

        // The room number stays on the profile so the room keeps them in its past tenants.
        const { data: updated, error: updErr } = await supabaseAdmin
          .from("tenants")
          .update({ status: "Left", left_date: leftDate })
          .eq("id", id)
          .select("*")
          .single();
        if (updErr) throw new HttpError(updErr.message, 500);

        // Months after the one they left in are not charged. The month they left in is charged unless
        // the owner says not to. The snapshot rows stay, with rent 0 and a note, so the record is kept.
        const leftMonth = leftDate.slice(0, 7);
        const chargeLeftMonth = body.chargeLeftMonth !== false;
        let clearQ = supabaseAdmin
          .from("room_history")
          .update({ monthly_rent: 0, notes: `Not charged: left on ${leftDate}` })
          .eq("tenant_id", id)
          .eq("event_type", "Stay");
        clearQ = chargeLeftMonth ? clearQ.gt("billing_month", leftMonth) : clearQ.gte("billing_month", leftMonth);
        const { error: clearErr } = await clearQ;
        if (clearErr) throw new HttpError(clearErr.message, 500);

        // No rent on this record: moving out never adds a charge.
        await supabaseAdmin.from("room_history").insert({
          room_number: existing.roomNumber || "",
          tenant_id: id,
          tenant_name: existing.name,
          tenant_phone: existing.phone || "",
          billing_month: leftDate.slice(0, 7),
          event_type: "Moved Out",
          from_room: existing.roomNumber || null,
          monthly_rent: null,
          notes: outNotes || `Left Room ${existing.roomNumber || "?"} on ${leftDate}`,
        });
        await recomputeRoomOccupancy(existing.roomNumber);
        return json({ tenant: updated });
      }

      // Every tenant photo in one go, for the avatars on the Tenants and
      // Applications pages. Lists leave photos out so the app opens fast.
      if (method === "GET" && path === "/admin/tenant-photos") {
        const { data, error } = await supabaseAdmin
          .from("tenants")
          .select("id, photo")
          .not("photo", "is", null)
          .neq("photo", "");
        if (error) throw new HttpError(error.message, 500);
        const photos: Record<string, string> = {};
        for (const r of await withFileLinks(data || [])) photos[String((r as any).id)] = (r as any).photo;
        return json({ data: photos });
      }

      const tenantFilesMatch = path.match(/^\/admin\/tenants\/(\d+)\/files$/);
      if (method === "GET" && tenantFilesMatch) {
        const { data, error } = await supabaseAdmin
          .from("tenants")
          .select("id, photo, id_type_1, id_file_1, id_type_2, id_file_2")
          .eq("id", Number(tenantFilesMatch[1]))
          .maybeSingle();
        if (error) throw new HttpError(error.message, 500);
        if (!data) throw new HttpError("Tenant not found.", 404);
        return json({ data: (await withFileLinks([data as any]))[0] });
      }

      const waiverMatch = path.match(/^\/admin\/tenants\/(\d+)\/waive-rent$/);
      if (method === "POST" && waiverMatch) {
        if (caller.role !== "owner") throw new HttpError("Owner access required.", 403);
        const body = await parseJson(req);
        const reason = String(body.reason || "").trim();
        const expected = Number(body.expected);
        if (!reason || reason.length > 240 || !Number.isFinite(expected) || expected <= 0)
          throw new HttpError("Enter a reason and check the rent amount.", 400);
        const { data, error } = await supabaseAdmin.rpc("waive_unpaid_month", {
          p_tenant: Number(waiverMatch[1]), p_month: String(body.month || ""),
          p_expected: expected, p_reason: reason,
        });
        if (error) throw new HttpError("Could not verify the rent charge. Refresh and check the balance.", 500);
        if (!data) throw new HttpError("Check for an invoice, a changed charge, a payment or a pending claim for this month first.", 409);
        return json({ waived: true });
      }

      const refundMatch = path.match(/^\/admin\/tenants\/(\d+)\/deposit-refund$/);
      if (method === "POST" && refundMatch) {
        if (caller.role !== "owner") throw new HttpError("Owner access required.", 403);
        const body = await parseJson(req);
        const id = Number(refundMatch[1]);
        const { data: held, error: heldErr } = await supabaseAdmin.from("tenants")
          .select("deposit_amount").eq("id", id).maybeSingle();
        if (heldErr) throw new HttpError(heldErr.message, 500);
        const deposit = Number(held?.deposit_amount || 0);
        const deduction = amountFrom(body.deduction, "amount kept back");
        const reason = String(body.reason || "").trim().slice(0, 120);
        if (deduction > deposit) throw new HttpError("You can't keep back more than the deposit.", 400);
        if (deduction > 0 && !reason) throw new HttpError("Say why part of the deposit is kept back.", 400);
        const { data, error } = await supabaseAdmin.from("tenants")
          .update({
            deposit_refunded_at: new Date().toISOString(),
            deposit_refund_method: deduction === deposit ? null : depositMethod(body.method),
            deposit_deduction: deduction,
            deposit_deduction_reason: deduction > 0 ? reason : null,
          })
          .eq("id", id).eq("status", "Left")
          .gt("deposit_amount", 0).is("deposit_refunded_at", null)
          .select("*").maybeSingle();
        if (error) throw new HttpError(error.message, 500);
        if (!data) throw new HttpError("No outstanding deposit for this former resident. Refresh the profile.", 409);
        return json({ tenant: data });
      }

      // Makes the month's rent invoices, a deposit receipt or a refund note. Tenants who already
      // have one are left alone, so pressing the button twice is harmless.
      if (method === "POST" && path === "/admin/invoices") {
        const body = await parseJson(req);
        const kind = body.kind as InvoiceKind;
        if (!INVOICE_KINDS.includes(kind)) throw new HttpError("Unknown invoice type.", 400);
        const month = kind === "rent" ? String(body.month || "") : null;
        if (month !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError("Choose a month.", 400);
        const ids = Array.isArray(body.tenantIds) ? new Set(body.tenantIds.map(Number)) : null;
        if (kind !== "rent" && !ids?.size) throw new HttpError("Choose a tenant.", 400);

        if (kind === "rent" && month === indiaMonth()) await ensureMonthlySnapshots();
        const settings = await getSettings();
        const [tenants, rooms, charges, existing] = await Promise.all([
          readAll(() => supabaseAdmin.from("tenants").select(TENANT_LIST_COLUMNS)),
          readAll(() => supabaseAdmin.from("rooms").select("*")),
          kind === "rent"
            ? readAll(() => supabaseAdmin.from("room_history").select("id, tenant_id, room_number, monthly_rent, event_type")
                .eq("billing_month", month).in("event_type", ["Stay", "Transferred", "Moved Out"]))
            : Promise.resolve([]),
          readAll(() => {
            const q = supabaseAdmin.from("invoices").select("id, tenant_id").eq("kind", kind).eq("status", "issued");
            return month ? q.eq("billing_month", month) : q;
          }),
        ]);
        const done = new Set(existing.map((i: any) => Number(i.tenant_id)));
        const created: any[] = [];
        const skipped: Array<{ tenantId: number; name: string; reason: string }> = [];
        for (const t of tenants) {
          const id = Number(t.id);
          if (ids && !ids.has(id)) continue;
          const skip = (reason: string) => skipped.push({ tenantId: id, name: t.name, reason });
          if (done.has(id)) {
            if (ids) skip("Already made.");
            continue;
          }
          let lines;
          let room = t.roomNumber;
          if (kind === "rent") {
            const mine = charges.filter((h: any) => Number(h.tenant_id) === id);
            const charge = Math.max(0, ...mine.map((h: any) => Number(h.monthly_rent || 0)));
            if (charge <= 0) {
              if (ids) skip("No rent is charged for this month.");
              continue;
            }
            if (settings.gstin && charge > GST_FREE_RENT_LIMIT) {
              skip("Rent is above ₹20,000, so it may need a GST tax invoice. Ask your CA.");
              continue;
            }
            room = mine.find((h: any) => h.event_type === "Stay")?.room_number || room;
            const type = findRoomType(settings.room_types, rooms.find((r: any) => r.number === room)?.type);
            const custom = t.rent_override !== null && t.rent_override !== undefined;
            lines = rentLines(charge, custom ? null : baseRentFor(type, parseOccupancy(t.occupancy)),
              t.uses_geyser ? settings.geyser_charge : 0);
          } else {
            if (Number(t.deposit_amount || 0) <= 0) { skip("No deposit was taken."); continue; }
            if (kind === "deposit_refund" && !t.deposit_refunded_at) { skip("The deposit isn't returned yet."); continue; }
            lines = depositLines(t, kind);
          }
          const { data: inv, error } = await supabaseAdmin.rpc("issue_invoice", {
            p_tenant: id, p_kind: kind, p_month: month, p_date: indiaToday(), p_lines: lines,
            p_total: lines.reduce((sum, l) => sum + l.amount, 0),
            p_seller: sellerOf(settings), p_buyer: buyerOf(t, room),
          });
          if (error) {
            if (error.code === "23505") { skip("Already made."); continue; }
            console.error("issue_invoice failed:", error);
            throw new HttpError(`${created.length} made. Something went wrong after that. Try again to make the rest.`, 500);
          }
          created.push(Array.isArray(inv) ? inv[0] : inv);
        }
        return json({ created, skipped }, 201);
      }

      const cancelInvoiceMatch = path.match(/^\/admin\/invoices\/(\d+)\/cancel$/);
      if (method === "POST" && cancelInvoiceMatch) {
        const body = await parseJson(req);
        const reason = String(body.reason || "").trim().slice(0, 200);
        if (!reason) throw new HttpError("Say why this is cancelled.", 400);
        const { data, error } = await supabaseAdmin.from("invoices")
          .update({ status: "cancelled", cancel_reason: reason, cancelled_at: new Date().toISOString() })
          .eq("id", Number(cancelInvoiceMatch[1])).eq("status", "issued").select("*").maybeSingle();
        if (error) throw new HttpError(error.message, 500);
        if (!data) throw new HttpError("Invoice not found, or already cancelled.", 404);
        return json({ invoice: data });
      }

      const tenantMatch = path.match(/^\/admin\/tenants\/(\d+)$/);
      if (tenantMatch) {
        const id = Number(tenantMatch[1]);
        if (method === "GET") {
          const [tenRes, payRes, claimRes, moveRes, firstStayRes] = await Promise.all([
            supabaseAdmin.from("tenants").select("*").eq("id", id).maybeSingle(),
            supabaseAdmin
              .from("payments")
              .select("*")
              .eq("tenantId", id)
              .order("date", { ascending: false }),
            supabaseAdmin
              .from("payment_claims")
              .select(CLAIM_PUBLIC_FIELDS + ", screenshot_path")
              .eq("tenant_id", id)
              .order("created_at", { ascending: false })
              .limit(30),
            supabaseAdmin
              .from("room_history")
              .select("id, room_number, billing_month, event_type, from_room, to_room, monthly_rent, notes, created_at")
              .eq("tenant_id", id)
              .in("event_type", ["Transferred", "Moved Out"])
              .order("created_at", { ascending: true }),
            supabaseAdmin
              .from("room_history")
              .select("room_number, billing_month")
              .eq("tenant_id", id)
              .eq("event_type", "Stay")
              .order("billing_month", { ascending: true })
              .order("id", { ascending: true })
              .limit(1)
              .maybeSingle(),
          ]);
          if (tenRes.error) throw new HttpError(tenRes.error.message, 500);
          if (payRes.error) throw new HttpError(payRes.error.message, 500);
          return json({
            tenant: tenRes.data || null,
            payments: payRes.data || [],
            claims: claimRes.data || [],
            roomEvents: moveRes.data || [],
            firstRoom: firstStayRes.data?.room_number || null,
          });
        }
        if (method === "PATCH") {
          const body = await parseJson(req);
          const { data: existing, error: exErr } = await supabaseAdmin
            .from("tenants")
            .select("*")
            .eq("id", id)
            .maybeSingle();
          if (exErr) throw new HttpError(exErr.message, 500);
          if (!existing) throw new HttpError("Tenant not found.", 404);

          const updates: Record<string, unknown> = {};
          if (body.name !== undefined) updates.name = String(body.name).trim();
          if (body.phone !== undefined) {
            updates.phone = await ownerMobile(body.phone, Number(id));
            if (updates.phone !== mobileKey(existing.phone)) updates.application_token = null;
          }
          if (body.email !== undefined) {
            const email = String(body.email || "").toLowerCase().trim();
            if (await isReservedEmail(email)) throw new HttpError("Enter a resident email.", 400);
            await checkNewLoginEmail(email, Number(id));
            updates.email = email || null;
            // A new email means a new login: the old one must stop opening this record.
            if (updates.email !== existing.email) updates.workos_user_id = null;
          }
          if (body.rentAmount !== undefined) {
            updates.rentAmount = Number(body.rentAmount) || 0;
          }
          if (body.joinDate !== undefined) {
            if (!isRealIsoDate(String(body.joinDate))) throw new HttpError("Enter a valid joining date.", 400);
            updates.joinDate = String(body.joinDate);
          }
          if (body.status !== undefined) {
            if (!["Active", "Notice Period", "Left"].includes(body.status)) throw new HttpError("Unknown status.", 400);
            updates.status = body.status;
          }
          if (body.rentStatus !== undefined) {
            updates.rentStatus = String(body.rentStatus);
          }
          if (body.notes !== undefined) {
            updates.notes = body.notes ? String(body.notes).trim() : null;
          }
          if (body.followup_date !== undefined) {
            updates.followup_date =
              typeof body.followup_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.followup_date.trim())
                ? body.followup_date.trim()
                : null;
          }
          if (body.followup_label !== undefined) {
            updates.followup_label = body.followup_label ? String(body.followup_label).trim() : null;
          }
          if (body.occupancy !== undefined) updates.occupancy = parseOccupancy(body.occupancy);
          if (body.uses_geyser !== undefined) updates.uses_geyser = Boolean(body.uses_geyser);
          if (body.rent_override !== undefined) {
            const raw = body.rent_override;
            const val = raw === null || raw === "" ? null : Number(raw);
            if (val !== null && (!Number.isFinite(val) || val < 0)) {
              throw new HttpError("Custom rent must be a number.", 400);
            }
            updates.rent_override = val;
          }

          const nextRoomNumber =
            body.roomNumber !== undefined
              ? body.roomNumber
                ? String(body.roomNumber).trim()
                : null
              : existing.roomNumber;

          const roomChanged = body.roomNumber !== undefined && nextRoomNumber !== existing.roomNumber;
          const rentRulesTouched =
            body.occupancy !== undefined || body.uses_geyser !== undefined || body.rent_override !== undefined;
          if (rentRulesTouched || roomChanged) {
            const nextRoom = await getRoomByNumber(nextRoomNumber);
            if (roomChanged && nextRoomNumber && !nextRoom) throw new HttpError(`Add room ${nextRoomNumber} first.`, 404);
            const wholeOffered = canTakeWhole(findRoomType((await getSettings()).room_types, nextRoom?.type));
            const merged = {
              roomNumber: nextRoomNumber,
              occupancy: (updates.occupancy ?? existing.occupancy) as string,
              uses_geyser: (updates.uses_geyser ?? existing.uses_geyser) as boolean,
              rent_override: (updates.rent_override !== undefined ? updates.rent_override : existing.rent_override) as
                | number
                | null,
            };
            if (!wholeOffered && merged.occupancy === "whole_room") {
              merged.occupancy = "bed";
              updates.occupancy = "bed";
            }
            if (updates.status !== "Left" && existing.status !== "Left") {
              await assertRoomFits(nextRoomNumber, existing.id, parseOccupancy(merged.occupancy));
            }
            if (rentRulesTouched || (existing.occupancy != null && body.rentAmount === undefined)) {
              const computed = await resolveTenantRent(merged);
              if (computed !== null) updates.rentAmount = computed;
            }
          }

          if (roomChanged) {
            updates.roomNumber = nextRoomNumber;
            await supabaseAdmin.from("room_history").insert({
              room_number: nextRoomNumber || existing.roomNumber || "",
              tenant_id: existing.id,
              tenant_name: String(updates.name || existing.name),
              tenant_phone: String(updates.phone ?? existing.phone ?? ""),
              billing_month: indiaMonth(),
              event_type: nextRoomNumber ? "Transferred" : "Moved Out",
              from_room: existing.roomNumber || null,
              to_room: nextRoomNumber || null,
              monthly_rent: Number(updates.rentAmount ?? existing.rentAmount) || null,
              notes: `Room updated from ${existing.roomNumber || "None"} to ${nextRoomNumber || "Unassigned"}`,
            });
          }

          if (updates.status === "Left" && existing.status !== "Left") {
            updates.left_date = indiaToday();
            if (existing.roomNumber) {
              await supabaseAdmin.from("room_history").insert({
                room_number: existing.roomNumber,
                tenant_id: existing.id,
                tenant_name: String(updates.name || existing.name),
                tenant_phone: String(updates.phone ?? existing.phone ?? ""),
                billing_month: indiaMonth(),
                event_type: "Moved Out",
                from_room: existing.roomNumber,
                monthly_rent: Number(updates.rentAmount ?? existing.rentAmount) || null,
                notes: "Marked Left by admin",
              });
            }
          }

          if (
            body.recordPayment === true &&
            updates.rentStatus === "Paid" &&
            existing.rentStatus !== "Paid"
          ) {
            const today = indiaToday();
            await supabaseAdmin.from("payments").insert({
              tenantId: existing.id,
              tenantName: updates.name || existing.name,
              room_number: nextRoomNumber || existing.roomNumber || null,
              billing_month: today.slice(0, 7),
              amount: Number(updates.rentAmount ?? existing.rentAmount) || 0,
              date: today,
              type: "Rent",
              method: "Cash",
            });
          }

          const { data: updated, error: updErr } = await supabaseAdmin
            .from("tenants")
            .update(updates)
            .eq("id", id)
            .select("*")
            .single();
          if (updErr) throw new HttpError(updErr.message, 500);

          if (roomChanged || updates.occupancy !== undefined || updates.status !== undefined) {
            await Promise.all([
              recomputeRoomOccupancy(existing.roomNumber),
              roomChanged ? recomputeRoomOccupancy(nextRoomNumber) : Promise.resolve(),
            ]);
          }
          if (
            body.applyThisMonth === true &&
            updates.rentAmount !== undefined &&
            Number(updates.rentAmount) !== Number(existing.rentAmount)
          ) {
            await setCurrentMonthRentSnapshot(updated, Number(updates.rentAmount));
          }
          return json({ tenant: updated });
        }
        if (method === "DELETE") {
          const { data: existing, error: exErr } = await supabaseAdmin
            .from("tenants")
            .select("*")
            .eq("id", id)
            .maybeSingle();
          if (exErr) throw new HttpError(exErr.message, 500);
          if (!existing) throw new HttpError("Tenant not found.", 404);

          if (existing.deposit_amount) throw new HttpError("Keep the deposit history. Use move out instead of deleting this resident.", 409);
          const { data: papers } = await supabaseAdmin.from("invoices").select("id").eq("tenant_id", id).limit(1);
          if (papers?.length) throw new HttpError("This tenant has invoices. Use move out so the record is kept.", 409);
          const { data: deleted, error: delErr } = await supabaseAdmin
            .from("tenants")
            .delete()
            .eq("id", id)
            .select("*");
          if (delErr) throw new HttpError(delErr.message, 500);
          if (!deleted || deleted.length === 0) {
            throw new HttpError("Tenant not found.", 404);
          }
          await removeTenantFiles(TENANT_HEAVY_COLUMNS.map((c) => existing[c]));
          await recomputeRoomOccupancy(existing.roomNumber);
          return json({ deleted: deleted[0] });
        }
      }

      const appApproveMatch = path.match(/^\/admin\/applications\/(\d+)\/approve$/);
      if (method === "POST" && appApproveMatch) {
        const id = Number(appApproveMatch[1]);
        const body = await parseJson(req);
        const roomNumber = String(body.roomNumber || "").trim();
        if (!roomNumber) throw new HttpError("Assign a room number before approving.", 400);
        const approveRoom = await getRoomByNumber(roomNumber);
        if (!approveRoom) throw new HttpError(`Add room ${roomNumber} first.`, 404);
        const settings = await getSettings();
        const occupancy: Occupancy = canTakeWhole(findRoomType(settings.room_types, approveRoom.type))
          ? parseOccupancy(body.occupancy) : "bed";
        const usesGeyser = Boolean(body.uses_geyser);
        const rentOverride =
          body.rent_override !== undefined && body.rent_override !== null && body.rent_override !== ""
            ? Number(body.rent_override)
            : null;
        const usesRentRules =
          body.occupancy !== undefined || body.uses_geyser !== undefined || body.rent_override !== undefined;
        const rentAmount = usesRentRules
          ? (await resolveTenantRent({ roomNumber, occupancy, uses_geyser: usesGeyser, rent_override: rentOverride })) ??
            Number(body.rentAmount)
          : Number(body.rentAmount);
        if (!Number.isFinite(rentAmount) || rentAmount <= 0) {
          throw new HttpError("Enter a valid monthly rent.", 400);
        }
        await assertRoomFits(roomNumber, id, occupancy);

        const { data: existing, error: exErr } = await supabaseAdmin
          .from("tenants")
          .select("*")
          .eq("id", id)
          .maybeSingle();
        if (exErr) throw new HttpError(exErr.message, 500);
        if (!existing) throw new HttpError("Application not found.", 404);
        const joining = ["pending", "rejected"].includes(existing.application_status) && !existing.approved_at && !existing.deposit_amount;

        const { error: updErr } = await supabaseAdmin
          .from("tenants")
          .update({
            application_status: "approved",
            ...(joining
              ? { ...depositFields(body, settings, existing.joinDate), due_on_first: settings.rent_due_rule === "first" }
              : {}),
            status: "Active",
            roomNumber,
            rentAmount,
            occupancy,
            uses_geyser: usesGeyser,
            rent_override: usesRentRules ? rentOverride : rentAmount,
            approved_at: existing.approved_at || new Date().toISOString(),
          })
          .eq("id", id);
        if (updErr) throw new HttpError(updErr.message, 500);

        {
          if (existing.roomNumber && existing.roomNumber !== roomNumber) await recomputeRoomOccupancy(existing.roomNumber);
          await recomputeRoomOccupancy(roomNumber);
          const currentBm = indiaMonth();
          const { data: existingStay } = await supabaseAdmin
            .from("room_history")
            .select("id")
            .eq("tenant_id", id)
            .eq("billing_month", currentBm)
            .eq("room_number", roomNumber)
            .maybeSingle();
          if (!existingStay) {
            await supabaseAdmin.from("room_history").insert({
              room_number: roomNumber,
              tenant_id: id,
              tenant_name: existing.name,
              tenant_phone: existing.phone || null,
              billing_month: currentBm,
              event_type: "Stay",
              monthly_rent: rentAmount,
              notes: "Application approved",
            });
          }
        }
        return json({ ok: true });
      }

      const appRejectMatch = path.match(/^\/admin\/applications\/(\d+)\/reject$/);
      if (method === "POST" && appRejectMatch) {
        const id = Number(appRejectMatch[1]);
        const { error } = await supabaseAdmin
          .from("tenants")
          .update({
            application_status: "rejected",
            status: "Left",
            rejected_at: new Date().toISOString(),
          })
          .eq("id", id);
        if (error) throw new HttpError(error.message, 500);
        return json({ ok: true });
      }

      if (method === "POST" && path === "/admin/payments") {
        const body = await parseJson(req);
        const tenantId = Number(body.tenantId);
        const amount = Number(body.amount);
        const date = String(body.date || "").trim() || indiaToday();
        const billingMonth =
          typeof body.billing_month === "string" && /^\d{4}-\d{2}$/.test(body.billing_month.trim())
            ? body.billing_month.trim()
            : date.slice(0, 7);
        const methodVal = String(body.method || "Cash").trim() || "Cash";
        const typeVal = String(body.type || "Rent").trim() || "Rent";
        if (typeVal === "Security Deposit") throw new HttpError("Record deposits during admission, separately from rent.", 400);
        const notes = body.notes ? String(body.notes).trim() : null;

        if (!tenantId || !Number.isFinite(amount) || amount <= 0) {
          throw new HttpError("Valid tenantId and positive amount are required.", 400);
        }

        const { data: tenantRow, error: tenErr } = await supabaseAdmin
          .from("tenants")
          .select("*")
          .eq("id", tenantId)
          .maybeSingle();
        if (tenErr) throw new HttpError(tenErr.message, 500);
        if (!tenantRow) throw new HttpError("Tenant not found.", 404);

        const roomNumber = body.room_number
          ? String(body.room_number).trim()
          : tenantRow.roomNumber || null;

        const payment = await insertPaymentForTenant(tenantRow, {
          amount,
          billingMonth,
          date,
          method: methodVal,
          type: typeVal,
          notes,
          roomNumber,
        });

        return json({ payment }, 201);
      }

      const claimShotMatch = path.match(/^\/admin\/payment-claims\/(\d+)\/screenshot$/);
      if (method === "GET" && claimShotMatch) {
        const id = Number(claimShotMatch[1]);
        const { data: claim, error } = await supabaseAdmin
          .from("payment_claims")
          .select("id, screenshot_path")
          .eq("id", id)
          .maybeSingle();
        if (error) throw new HttpError(error.message, 500);
        if (!claim) throw new HttpError("Payment claim not found.", 404);
        if (!claim.screenshot_path) throw new HttpError("No screenshot was attached.", 404);
        if (!String(claim.screenshot_path).startsWith(`${currentPg()}/`)) throw new HttpError("Could not open the screenshot.", 500);
        const { data: signed, error: signErr } = await rootDb.storage
          .from(SCREENSHOT_BUCKET)
          .createSignedUrl(claim.screenshot_path, 600);
        if (signErr || !signed?.signedUrl) {
          throw new HttpError("Could not open the screenshot.", 500);
        }
        return json({ url: signed.signedUrl });
      }

      const claimDecisionMatch = path.match(/^\/admin\/payment-claims\/(\d+)\/(approve|reject)$/);
      if (method === "POST" && claimDecisionMatch) {
        const id = Number(claimDecisionMatch[1]);
        const decision = claimDecisionMatch[2];
        const body = await parseJson(req);

        const { data: claim, error: claimErr } = await supabaseAdmin
          .from("payment_claims")
          .select("*")
          .eq("id", id)
          .maybeSingle();
        if (claimErr) throw new HttpError(claimErr.message, 500);
        if (!claim) throw new HttpError("Payment claim not found.", 404);
        if (claim.status !== "pending") {
          throw new HttpError(`This payment was already ${claim.status}.`, 409);
        }

        const reviewedAt = new Date().toISOString();
        if (decision === "reject") {
          const reason = String(body.reason || "").trim().slice(0, 200) || null;
          const { data, error } = await supabaseAdmin
            .from("payment_claims")
            .update({
              status: "rejected",
              reject_reason: reason,
              reviewed_at: reviewedAt,
              reviewed_by: caller.email,
            })
            .eq("id", id)
            .eq("status", "pending")
            .select(CLAIM_PUBLIC_FIELDS)
            .maybeSingle();
          if (error) throw new HttpError(error.message, 500);
          if (!data) throw new HttpError("This payment was already checked.", 409);
          return json({ claim: data });
        }

        const amount =
          body.amount !== undefined && Number(body.amount) > 0 ? Number(body.amount) : Number(claim.amount);
        const billingMonth =
          typeof body.billing_month === "string" && /^\d{4}-\d{2}$/.test(body.billing_month.trim())
            ? body.billing_month.trim()
            : claim.billing_month;

        // Claim the row first so two quick taps can't create two payments.
        const { data: locked, error: lockErr } = await supabaseAdmin
          .from("payment_claims")
          .update({ status: "approved", reviewed_at: reviewedAt, reviewed_by: caller.email })
          .eq("id", id)
          .eq("status", "pending")
          .select("id")
          .maybeSingle();
        if (lockErr) throw new HttpError(lockErr.message, 500);
        if (!locked) throw new HttpError("This payment was already checked.", 409);

        const { data: tenantRow, error: tenErr } = await supabaseAdmin
          .from("tenants")
          .select("*")
          .eq("id", claim.tenant_id)
          .maybeSingle();
        if (tenErr || !tenantRow) {
          await supabaseAdmin
            .from("payment_claims")
            .update({ status: "pending", reviewed_at: null, reviewed_by: null })
            .eq("id", id);
          throw new HttpError("Tenant not found for this payment.", 404);
        }

        let payment: any;
        try {
          payment = await insertPaymentForTenant(tenantRow, {
            amount,
            billingMonth,
            date: indiaToday(new Date(claim.created_at || reviewedAt)),
            method: claim.method || "UPI",
            type: "Rent",
            notes: claim.utr ? `UTR ${claim.utr} (checked from tenant's screenshot)` : "Checked from tenant's report",
            roomNumber: claim.room_number,
          });
        } catch (e) {
          await supabaseAdmin
            .from("payment_claims")
            .update({ status: "pending", reviewed_at: null, reviewed_by: null })
            .eq("id", id);
          throw e;
        }

        const { data: updatedClaim } = await supabaseAdmin
          .from("payment_claims")
          .update({ payment_id: payment.id, amount, billing_month: billingMonth })
          .eq("id", id)
          .select(CLAIM_PUBLIC_FIELDS)
          .maybeSingle();
        return json({ claim: updatedClaim, payment });
      }

      const paymentMatch = path.match(/^\/admin\/payments\/(\d+)$/);
      if (method === "PATCH" && paymentMatch) {
        const id = Number(paymentMatch[1]);
        const body = await parseJson(req);

        const { data: existing, error: findErr } = await supabaseAdmin
          .from("payments")
          .select("*")
          .eq("id", id)
          .maybeSingle();
        if (findErr) throw new HttpError(findErr.message, 500);
        if (!existing) throw new HttpError("Payment not found.", 404);

        const updates: Record<string, unknown> = {};
        if (body.amount !== undefined) {
          const amount = Number(body.amount);
          if (!Number.isFinite(amount) || amount <= 0) {
            throw new HttpError("Amount must be more than 0.", 400);
          }
          updates.amount = amount;
        }
        if (body.date !== undefined) {
          const date = String(body.date || "").trim();
          if (!isRealIsoDate(date)) throw new HttpError("Enter a valid payment date.", 400);
          updates.date = date;
        }
        if (body.billing_month !== undefined) {
          const bm = String(body.billing_month || "").trim();
          if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(bm)) throw new HttpError("Enter a valid rent month.", 400);
          updates.billing_month = bm;
        }
        if (body.method !== undefined) {
          const m = String(body.method || "").trim().slice(0, 60);
          if (!m) throw new HttpError("Choose a payment mode.", 400);
          updates.method = m;
        }
        if (body.type !== undefined) {
          const t = String(body.type || "").trim();
          if (t === "Security Deposit" && existing.type !== t) throw new HttpError("Deposits are recorded during admission.", 400);
          if (!["Rent", "Security Deposit", "Bill", "Other"].includes(t)) {
            throw new HttpError("Unknown payment type.", 400);
          }
          updates.type = t;
        }
        if (body.notes !== undefined) {
          const n = body.notes === null ? "" : String(body.notes).trim().slice(0, 500);
          updates.notes = n || null;
        }
        if (Object.keys(updates).length === 0) {
          throw new HttpError("Nothing to change.", 400);
        }

        const { data, error } = await supabaseAdmin
          .from("payments")
          .update(updates)
          .eq("id", id)
          .select("*")
          .maybeSingle();
        if (error) throw new HttpError(error.message, 500);
        if (!data) throw new HttpError("Payment not found.", 404);
        await refreshTenantRentStatus(existing.tenantId);
        return json({ payment: data });
      }

      if (method === "DELETE" && paymentMatch) {
        const id = Number(paymentMatch[1]);
        const { data, error } = await supabaseAdmin
          .from("payments")
          .delete()
          .eq("id", id)
          .select("*");
        if (error) throw new HttpError(error.message, 500);
        if (!data || data.length === 0) throw new HttpError("Payment not found.", 404);
        await refreshTenantRentStatus(data[0].tenantId);
        return json({ deleted: data[0] });
      }

      if (method === "POST" && path === "/admin/expenses") {
        const body = await parseJson(req);
        const title = String(body.title || "").trim();
        const amount = Number(body.amount);
        const category = String(body.category || "Maintenance").trim();
        const date =
          String(body.date || "").trim() ||
          indiaToday();
        const description = String(body.description || "").trim();

        if (!title || !Number.isFinite(amount) || amount < 0) {
          throw new HttpError("Valid title and amount are required.", 400);
        }

        const { data, error } = await supabaseAdmin
          .from("expenses")
          .insert({
            title,
            amount,
            category,
            date,
            description,
          })
          .select("*")
          .single();
        if (error) throw new HttpError(error.message, 500);
        return json({ expense: data }, 201);
      }

      const expenseMatch = path.match(/^\/admin\/expenses\/(\d+)$/);
      if (method === "DELETE" && expenseMatch) {
        const id = Number(expenseMatch[1]);
        const { data, error } = await supabaseAdmin
          .from("expenses")
          .delete()
          .eq("id", id)
          .select("*");
        if (error) throw new HttpError(error.message, 500);
        if (!data || data.length === 0) throw new HttpError("Expense not found.", 404);
        return json({ deleted: data[0] });
      }

      const complaintMatch = path.match(/^\/admin\/complaints\/(\d+)$/);
      if (complaintMatch) {
        const id = Number(complaintMatch[1]);
        if (method === "PATCH") {
          const body = await parseJson(req);
          const status = String(body.status || "");
          if (!["Pending", "In Progress", "Resolved"].includes(status)) {
            throw new HttpError("Invalid complaint status.", 400);
          }
          const { data, error } = await supabaseAdmin
            .from("complaints")
            .update({ status })
            .eq("id", id)
            .select("*")
            .maybeSingle();
          if (error) throw new HttpError(error.message, 500);
          if (!data) throw new HttpError("Complaint not found.", 404);
          return json({ complaint: data });
        }
        if (method === "DELETE") {
          const { data, error } = await supabaseAdmin
            .from("complaints")
            .delete()
            .eq("id", id)
            .select("*");
          if (error) throw new HttpError(error.message, 500);
          if (!data || data.length === 0) {
            throw new HttpError("Complaint not found.", 404);
          }
          return json({ deleted: data[0] });
        }
      }

      // Applies the current rates to every tenant without a custom rent. This month's dues are
      // already fixed by this month's snapshot, so the new rents count from next month.
      if (method === "POST" && path === "/admin/rent/recalculate") {
        await ensureMonthlySnapshots();
        const settings = await getSettings();
        const { data: list, error } = await supabaseAdmin
          .from("tenants")
          .select("id, name, roomNumber, rentAmount, occupancy, uses_geyser, rent_override, status, application_status")
          .neq("status", "Left")
          .not("roomNumber", "is", null);
        if (error) throw new HttpError(error.message, 500);
        const changed: Array<{ id: number; name: string; from: number; to: number }> = [];
        for (const t of list || []) {
          if (t.application_status === "pending" || t.application_status === "rejected") continue;
          if (t.rent_override !== null && t.rent_override !== undefined) continue;
          const next = await resolveTenantRent(t, settings);
          if (next === null || Number(next) === Number(t.rentAmount || 0)) continue;
          changed.push({ id: t.id, name: t.name, from: Number(t.rentAmount || 0), to: next });
        }
        if (url.searchParams.get("preview") === "1") return json({ preview: true, changed });
        for (const c of changed) {
          await supabaseAdmin.from("tenants").update({ rentAmount: c.to }).eq("id", c.id);
        }
        return json({ preview: false, changed });
      }

      if (method === "PUT" && path === "/admin/settings") {
        const body = await parseJson(req);
        const before = await getSettings();
        const details = pgDetailsFrom({ ...before, ...body });
        const code = (key: string, pattern: RegExp, message: string) => {
          const v = String(body[key] ?? (before as any)[key] ?? "").trim().toUpperCase();
          if (v && !pattern.test(v)) throw new HttpError(message, 400);
          return v || null;
        };
        const payload = {
          ...details,
          gstin: code("gstin", /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, "Check the GSTIN. It has 15 letters and numbers."),
          pan: code("pan", /^[A-Z]{5}\d{4}[A-Z]$/, "Check the PAN. It has 10 letters and numbers."),
          sac_code: code("sac_code", /^\d{4,8}$/, "The SAC code is 4 to 8 numbers."),
          invoice_note: String(body.invoice_note ?? before.invoice_note ?? "").trim().slice(0, 300) || null,
        };

        // A type that rooms are using can change its rent, but not disappear or change its beds.
        const { data: rooms, error: roomsErr } = await supabaseAdmin.from("rooms").select("id, number, type, capacity");
        if (roomsErr) throw new HttpError(roomsErr.message, 500);
        for (const r of rooms || []) {
          const type = findRoomType(details.room_types, r.type);
          if (!type) throw new HttpError(`Room ${r.number} is still a ${r.type}. Change that room's type first.`, 409);
          if (type.beds !== Number(r.capacity)) {
            throw new HttpError(`Room ${r.number} is a ${r.type} with ${r.capacity} beds. Add a new type instead of changing the beds.`, 409);
          }
        }
        const { data, error } = await supabaseAdmin.from("settings").update(payload).not("id", "is", null).select("*").single();
        if (error) throw new HttpError(error.message, 500);
        for (const type of details.room_types) {
          await supabaseAdmin.from("rooms").update({ type: type.name, price: type.bedRent }).ilike("type", type.name.replace(/[%_\\]/g, "\\$&"));
        }
        if (details.rent_due_rule !== before.rent_due_rule) {
          await supabaseAdmin.from("tenants").update({ due_on_first: details.rent_due_rule === "first" }).neq("status", "Left");
        }
        return json({ settings: data });
      }

      if (method === "POST" && path === "/admin/invitations") {
        const body = await parseJson(req);
        const tenantId = Number(body.tenantId);
        const tenantEmail = String(body.tenantEmail || "").toLowerCase().trim();
        const tenantName = String(body.tenantName || "").trim();
        if (!tenantId || !tenantEmail || !tenantName) {
          throw new HttpError("Missing tenantId, tenantEmail, or tenantName.", 400);
        }

        const { data: recentInvite } = await supabaseAdmin
          .from("invitations")
          .select("*")
          .eq("tenant_id", tenantId)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (recentInvite && !recentInvite.is_accepted) {
          const ageMs = Date.now() - new Date(recentInvite.created_at).getTime();
          if (ageMs < 60 * 60 * 1000) {
            return json({ invitation: recentInvite, reused: true });
          }
        }

        const token = generateInviteToken();
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        const { data: created, error } = await supabaseAdmin
          .from("invitations")
          .insert({
            token,
            tenant_id: tenantId,
            tenant_email: tenantEmail,
            tenant_name: tenantName,
            is_accepted: false,
            expires_at: expiresAt,
          })
          .select("*")
          .single();
        if (error) throw new HttpError(error.message, 500);
        return json({ invitation: created, reused: false }, 201);
      }

      if (method === "POST" && path === "/admin/ai") {
        const body = await parseJson(req);
        const queryText = String(body.query || "").trim();
        if (!queryText) throw new HttpError("Query is required.", 400);
        if (!GEMINI_API_KEY) {
          return json({
            configured: false,
            text: "AI Assistant is not configured yet. Add GEMINI_API_KEY in Supabase Edge Function secrets to enable it.",
          });
        }

        const [tenRes, roomRes, payRes, expRes] = await Promise.all([
          supabaseAdmin.from("tenants").select("name, roomNumber, status, rentStatus, left_date"),
          supabaseAdmin.from("rooms").select("number, type, status, price"),
          supabaseAdmin.from("payments").select("amount, billing_month, date, method"),
          supabaseAdmin.from("expenses").select("amount"),
        ]);

        const tenantsList = tenRes.data || [];
        const activeTenantsList = tenantsList.filter((t: any) => t.status !== "Left");
        const leftTenantsList = tenantsList.filter((t: any) => t.status === "Left");
        const roomsList = roomRes.data || [];
        const totalRevenue = (payRes.data || []).reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
        const byMonth: Record<string, number> = {};
        (payRes.data || []).forEach((p: any) => {
          const m = p.billing_month || (p.date ? String(p.date).slice(0, 7) : "Unknown");
          byMonth[m] = (byMonth[m] || 0) + Number(p.amount || 0);
        });
        const totalExpenses = (expRes.data || []).reduce((s: number, e: any) => s + Number(e.amount || 0), 0);
        const occupiedRooms = roomsList.filter((r: any) => r.status === "Occupied").length;

        const prompt = `You are an AI assistant for a PG (paying guest accommodation) owner.
CURRENT STATUS:
- Active Tenants: ${activeTenantsList.length} (Former/Left Tenants in History: ${leftTenantsList.length})
- Total Rooms: ${roomsList.length}
- Occupied Rooms: ${occupiedRooms}
- Revenue By Billing Month: ${Object.entries(byMonth).sort().map(([m, amt]) => `${m}: ₹${amt}`).join(", ")}
- Total All-Time Revenue: ₹${totalRevenue}
- Total All-Time Expenses: ₹${totalExpenses}

ACTIVE TENANTS:
${activeTenantsList.map((t: any) => `- ${t.name} (Room ${t.roomNumber}): ${t.status}, Rent: ${t.rentStatus}`).join("\n")}

FORMER / LEFT TENANTS:
${leftTenantsList.map((t: any) => `- ${t.name} (Room ${t.roomNumber}, Left: ${t.left_date || "date not recorded"})`).join("\n")}

ROOM LIST:
${roomsList.map((r: any) => `- ${r.number} (${r.type}): ${r.status}, ₹${r.price}`).join("\n")}

User Query: ${queryText}
Be concise, professional, and helpful.`;

        const result = await generateWithFallback(prompt, {
          apiKey: GEMINI_API_KEY,
          models: buildModelList(GEMINI_MODEL, GEMINI_FALLBACK_MODELS),
        });
        if (!result.ok) {
          console.error(
            `Gemini gave no answer after ${result.tries} tries (last status ${result.lastStatus ?? "none"})`
          );
          throw new HttpError(
            result.busy
              ? "Google's AI is very busy right now, so I couldn't get an answer. Please try again in a minute."
              : "The AI service couldn't answer that just now. Please try again in a bit.",
            result.busy ? 503 : 502
          );
        }
        const text = result.text || "I couldn't generate a response based on the current data.";
        return json({ configured: true, text });
      }
    }

    throw new HttpError(`Route not found: ${method} ${path}`, 404);
  } catch (err) {
    if (err instanceof HttpError || err instanceof BillingError) {
      return errResponse(err.message, err.status);
    }
    console.error("Unhandled pg-api error:", err);
    return errResponse("Internal server error.", 500);
  }
}

Deno.serve((req) => runInScope(() => handleRequest(req)));
