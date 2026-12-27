/** Paying for a PG before it is made. A browser saying "paid" counts for nothing here. */
import type { Gateway, GatewayOrder } from "./gateways.ts";
import { isPlan, PLANS, type PlanId } from "./plans.ts";

/** A checkout left open can be picked up again for this long, instead of making another order. */
const REUSE_MS = 30 * 60 * 1000;
const FIELDS = "id, gateway, gateway_order_id, plan, amount_paise, status, used_at, created_at";

export class BillingError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const found = (r: { data: any; error: any }) => {
  if (r.error) {
    console.error("plan_orders:", r.error);
    throw new BillingError("Could not read the payment. Try again.", 503);
  }
  return r.data;
};

/** This login's payment that hasn't opened a PG yet. */
export async function unusedPayment(db: any, userId: string): Promise<{ id: number; plan: PlanId } | null> {
  const rows = found(await db.from("plan_orders").select(FIELDS)
    .eq("workos_user_id", userId).eq("status", "paid").is("used_at", null).order("id").limit(1));
  return rows[0] || null;
}

export async function startOrder(db: any, gateway: Gateway, user: { id: string; email: string | null }, plan: unknown) {
  if (!isPlan(plan)) throw new BillingError("Choose the monthly or the yearly plan.", 400);
  if (await unusedPayment(db, user.id)) throw new BillingError("You have already paid. Refresh the page to continue.", 409);
  const amount = PLANS[plan].rupees * 100;
  const checkout = (orderId: string) => ({ gateway: gateway.name, key: gateway.publicKey, orderId, amount, currency: "INR", plan });

  const open = found(await db.from("plan_orders").select(FIELDS).eq("workos_user_id", user.id)
    .eq("gateway", gateway.name).eq("plan", plan).eq("status", "created").eq("amount_paise", amount)
    .gt("created_at", new Date(Date.now() - REUSE_MS).toISOString()).order("id", { ascending: false }).limit(1))[0];
  if (open) return checkout(open.gateway_order_id);

  let orderId: string;
  try {
    orderId = await gateway.createOrder({ amount, receipt: `kp_${crypto.randomUUID().slice(0, 18)}` });
  } catch (e) {
    console.error("createOrder failed:", e);
    throw new BillingError("Could not start the payment. Nothing was charged. Try again.", 502);
  }
  found(await db.from("plan_orders").insert({
    gateway: gateway.name, gateway_order_id: orderId, workos_user_id: user.id, email: user.email,
    plan, amount_paise: amount,
  }));
  return checkout(orderId);
}

/** Saves what the payment company said. Safe to call again with the same news. */
export async function record(db: any, gateway: Gateway, news: GatewayOrder): Promise<void> {
  if (!news.paid) return;
  const row = found(await db.from("plan_orders").select(FIELDS)
    .eq("gateway", gateway.name).eq("gateway_order_id", news.orderId).maybeSingle());
  if (!row || row.status === "paid") return;
  if (news.currency !== "INR" || news.amountPaid !== Number(row.amount_paise)) {
    console.error(`Order ${row.id} was paid with a different amount, so it opens nothing.`);
    return;
  }
  found(await db.from("plan_orders").update({
    status: "paid", paid_at: new Date().toISOString(), gateway_payment_id: news.paymentId,
  }).eq("id", row.id).eq("status", "created"));
}

/** Looks up this login's own unpaid orders with the payment company, for when its message is late. */
export async function checkOrders(db: any, gateway: Gateway, userId: string) {
  const rows = found(await db.from("plan_orders").select(FIELDS).eq("workos_user_id", userId)
    .eq("gateway", gateway.name).eq("status", "created").order("id", { ascending: false }).limit(3));
  for (const row of rows) {
    try {
      await record(db, gateway, await gateway.readOrder(row.gateway_order_id));
    } catch (e) {
      if (e instanceof BillingError) throw e;
      console.error("readOrder failed:", e);
    }
  }
  return unusedPayment(db, userId);
}
