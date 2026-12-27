/**
 * Payment companies. The rest of the server knows only the Gateway shape, so another company is
 * one more entry in GATEWAYS and one more case in lib/checkout.ts.
 *
 * PAYMENT_GATEWAY picks one. While it is empty, nobody is asked to pay. PAYMENT_TESTERS, a list of
 * sign-in emails, keeps payments to those people while the test keys are in use.
 */
export interface GatewayOrder {
  orderId: string;
  paid: boolean;
  /** What was really paid, in paise. */
  amountPaid: number;
  currency: string;
  paymentId: string | null;
}

export interface Gateway {
  name: string;
  /** Safe to show in the browser. */
  publicKey: string;
  createOrder(input: { amount: number; receipt: string }): Promise<string>;
  /** Asks the payment company itself, never the browser. */
  readOrder(orderId: string): Promise<GatewayOrder>;
  /** Null when the message is about something else. Throws when the signature is wrong. */
  readWebhook(body: string, headers: Headers): Promise<GatewayOrder | null>;
}

type Env = (name: string) => string | undefined;

/** Compares without giving away, by its timing, how much of a guess was right. */
export function sameText(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export async function hmacHex(secret: string, text: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(text));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function razorpay(env: Env): Gateway {
  const need = (name: string) => {
    const value = env(name);
    if (!value) throw new Error(`Set the ${name} secret.`);
    return value;
  };
  const id = need("RAZORPAY_KEY_ID"), secret = need("RAZORPAY_KEY_SECRET");

  const api = async (path: string, body?: unknown) => {
    const res = await fetch(`https://api.razorpay.com/v1${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Basic ${btoa(`${id}:${secret}`)}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`Razorpay answered ${res.status} ${data?.error?.code || ""}`);
    return data;
  };
  const from = (order: any, paymentId: string | null): GatewayOrder => ({
    orderId: String(order.id), paid: order.status === "paid", amountPaid: Number(order.amount_paid),
    currency: String(order.currency), paymentId,
  });

  return {
    name: "razorpay",
    publicKey: id,
    async createOrder({ amount, receipt }) {
      const order = await api("/orders", { amount, currency: "INR", receipt });
      if (!order?.id) throw new Error("Razorpay gave no order.");
      return String(order.id);
    },
    async readOrder(orderId) {
      return from(await api(`/orders/${encodeURIComponent(orderId)}`), null);
    },
    async readWebhook(body, headers) {
      const hookSecret = need("RAZORPAY_WEBHOOK_SECRET");
      if (!sameText(await hmacHex(hookSecret, body), headers.get("x-razorpay-signature") || "")) {
        throw new Error("Wrong signature.");
      }
      const event = JSON.parse(body);
      const order = event?.payload?.order?.entity;
      if (event?.event !== "order.paid" || !order) return null;
      return from(order, event.payload.payment?.entity?.id || null);
    },
  };
}

const GATEWAYS: Record<string, (env: Env) => Gateway> = { razorpay };

/** False for everyone but the testers while there is a list of them. */
export function paysHere(env: Env, email: string | null): boolean {
  const testers = (env("PAYMENT_TESTERS") || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  return !testers.length || testers.includes((email || "").trim().toLowerCase());
}

/** Null when payments are off. A half-finished setup throws, so nobody gets in without paying. */
export function gatewayFrom(env: Env): Gateway | null {
  const name = env("PAYMENT_GATEWAY");
  if (!name) return null;
  if (!GATEWAYS[name]) throw new Error("PAYMENT_GATEWAY names a payment company the server doesn't know.");
  return GATEWAYS[name](env);
}
