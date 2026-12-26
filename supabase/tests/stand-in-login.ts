// For the live check only. Gives the server a sign-in key that exists just inside this process, so
// nobody outside can use it, and holds on to its request handler instead of putting it on the web.
import { exportJWK, generateKeyPair, SignJWT } from "npm:jose@5.9.6";

const realGet = Deno.env.get.bind(Deno.env);
Deno.env.get = (key: string) =>
  key === "WORKOS_CLIENT_ID" ? "live_check" : key === "WORKOS_API_KEY" ? "" : realGet(key);

let keys: any;
const pair = () => (keys ||= generateKeyPair("ES256"));
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: any, init?: any) => {
  if (!String(input?.url || input).startsWith("https://api.workos.com/")) return realFetch(input, init);
  return Response.json({ keys: [{ ...(await exportJWK((await pair()).publicKey)), kid: "live", alg: "ES256" }] });
};

let handler: (req: Request) => Promise<Response>;
export const realServe = Deno.serve.bind(Deno);
(Deno as any).serve = (h: typeof handler) => { handler = h; };

export async function call(method: string, path: string, body?: unknown, email?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (email) {
    headers["x-workos-token"] = await new SignJWT({ email, email_verified: true })
      .setProtectedHeader({ alg: "ES256", kid: "live" }).setSubject("user_" + email)
      .setIssuedAt().setExpirationTime("10m").sign((await pair()).privateKey);
  }
  const res = await handler(new Request("http://localhost/pg-api" + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  }));
  return { s: res.status, b: await res.json() };
}
