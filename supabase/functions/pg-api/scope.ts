/**
 * Keeps every query inside one PG.
 *
 * Each request runs in its own scope. Once we know which PG the person belongs to, enterPg()
 * fixes it for the rest of the request, and the client from scopedClient() then adds that PG to
 * every read and write. If a route forgets to work out the PG first, the query fails instead of
 * reading everybody's rows.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage<{ pgId: number | null }>();

export function runInScope<T>(fn: () => Promise<T>): Promise<T> {
  return scope.run({ pgId: null }, fn);
}

export function enterPg(pgId: unknown): void {
  const store = scope.getStore();
  const id = Number(pgId);
  if (!store || !Number.isSafeInteger(id) || id <= 0) throw new Error("No PG for this request.");
  if (store.pgId !== null && store.pgId !== id) throw new Error("A request can only touch one PG.");
  store.pgId = id;
}

export function currentPg(): number {
  const id = scope.getStore()?.pgId;
  if (!id) throw new Error("No PG for this request.");
  return id;
}

function withoutPg(values: any) {
  if (values && typeof values === "object" && "pg_id" in values) throw new Error("A record can't change PG.");
  return values;
}

export function scopedClient(root: any): any {
  return {
    from(table: string) {
      const pg_id = currentPg();
      const stamp = (rows: any) =>
        Array.isArray(rows) ? rows.map((r) => ({ ...withoutPg(r), pg_id })) : { ...withoutPg(rows), pg_id };
      return {
        select: (...a: any[]) => root.from(table).select(...a).eq("pg_id", pg_id),
        insert: (rows: any, ...a: any[]) => root.from(table).insert(stamp(rows), ...a),
        update: (values: any, ...a: any[]) => root.from(table).update(withoutPg(values), ...a).eq("pg_id", pg_id),
        delete: (...a: any[]) => root.from(table).delete(...a).eq("pg_id", pg_id),
      };
    },
    /** Every function called this way takes the PG as p_pg. */
    rpc: (name: string, args: Record<string, unknown> = {}) => root.rpc(name, { ...args, p_pg: currentPg() }),
  };
}
