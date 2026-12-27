/** The parts of the Supabase client that pg-api uses, over arrays kept in this tab. */
type Row = Record<string, any>;
type Tables = Record<string, Row[]>;

const SAVED = 'kirayepay_demo_db';
const DEFAULTS: Record<string, Row> = {
  pgs: { plan_status: 'trial', paid_until: null },
  pg_members: { workos_user_id: null },
  plan_orders: { status: 'created', used_at: null, paid_at: null, gateway_payment_id: null },
  settings: { address: '', managerName: '', managerPhone: '', room_types: [], geyser_charge: 0, default_deposit: 0,
    rent_due_rule: 'joining', gstin: null, pan: null, sac_code: null, invoice_note: null },
  rooms: { price: 0, floor: null, status: 'Available', current_occupancy: 0 },
  tenants: { roomNumber: null, joinDate: null, left_date: null, status: 'Active', rentStatus: 'Pending', phone: null,
    email: null, rentAmount: 0, occupancy: 'bed', uses_geyser: false, rent_override: null, due_on_first: false,
    address: null, home_address: null, father_name: null, emergency_name: null, emergency_phone: null,
    office_name: null, office_address: null, photo: null, id_type_1: null, id_file_1: null, id_type_2: null,
    id_file_2: null, notes: null, followup_date: null, followup_label: null, workos_user_id: null,
    application_status: null, application_token: null, application_submitted_at: null, approved_at: null,
    rejected_at: null, deposit_amount: 0, deposit_received_at: null, deposit_method: null, deposit_refunded_at: null,
    deposit_refund_method: null, deposit_deduction: 0, deposit_deduction_reason: null },
  payments: { tenantName: null, room_number: null, billing_month: null, type: 'Rent', method: 'Cash', notes: null },
  payment_claims: { tenant_name: null, room_number: null, method: 'UPI', utr: null, screenshot_path: null,
    status: 'pending', reject_reason: null, payment_id: null, reviewed_at: null, reviewed_by: null },
  room_history: { tenant_id: null, tenant_name: null, tenant_phone: null, billing_month: null, from_room: null,
    to_room: null, monthly_rent: null, waived_rent: null, waiver_reason: null, notes: null },
  expenses: { category: null, date: null, description: null },
  complaints: { tenantName: null, priority: 'Medium', status: 'Pending', date: null },
  invitations: { tenant_name: null, is_accepted: false, accepted_at: null },
  invoices: { billing_month: null, status: 'issued', cancel_reason: null, cancelled_at: null },
  invoice_counters: {},
};
const low = (v: unknown) => String(v).toLowerCase();
/** Same unique rules as the migrations. A null key means the rule doesn't apply to that row. */
const UNIQUE: Record<string, Array<(r: Row) => string | null>> = {
  pg_members: [(r) => r.email, (r) => r.workos_user_id],
  settings: [(r) => String(r.pg_id)],
  rooms: [(r) => `${r.pg_id}|${low(r.number)}`],
  tenants: [(r) => (r.email ? `${r.pg_id}|${low(r.email)}` : null), (r) => r.application_token],
  invoices: [
    (r) => `${r.pg_id}|${r.number}`,
    (r) => (r.status === 'issued' ? `${r.pg_id}|${r.tenant_id}|${r.kind}|${r.billing_month || ''}` : null),
  ],
};

let tables: Tables = {};
let lastId = 0;
const files = new Map<string, string>();

try {
  const saved = JSON.parse(sessionStorage.getItem(SAVED) || 'null');
  if (saved) ({ tables, lastId } = saved);
} catch { /* start empty */ }

function save() {
  // Survives a page refresh, not a closed tab. Too big to save (photos): it just won't survive a refresh.
  try { sessionStorage.setItem(SAVED, JSON.stringify({ tables, lastId })); } catch { /* keep going */ }
}
const rowsOf = (t: string): Row[] => {
  if (!DEFAULTS[t]) throw new Error(`No table ${t} in the demo.`);
  return (tables[t] ||= []);
};
const copy = <T,>(v: T): T => structuredClone(v);
const same = (a: any, b: any) => a !== null && a !== undefined && String(a) === String(b);
const less = (a: any, b: any) => (typeof a === 'number' ? a < Number(b) : String(a) < String(b));

class DbError extends Error {
  constructor(message: string, public code = '') { super(message); }
}

function check(t: string, row: Row) {
  for (const key of UNIQUE[t] || []) {
    const k = key(row);
    if (k !== null && k !== undefined && rowsOf(t).some((r) => r !== row && r.id !== row.id && key(r) === k)) {
      throw new DbError('duplicate key value violates unique constraint', '23505');
    }
  }
}

function insert(t: string, values: Row): Row {
  const row: Row = { ...copy(DEFAULTS[t]), created_at: new Date().toISOString(), id: ++lastId };
  for (const [k, v] of Object.entries(values)) if (v !== undefined) row[k] = copy(v);
  check(t, row);
  rowsOf(t).push(row);
  return row;
}

/** Deleting a tenant or a payment does to the other tables what the foreign keys do. */
function remove(t: string, gone: Row[]) {
  const ids = new Set(gone.map((r) => r.id));
  tables[t] = rowsOf(t).filter((r) => !ids.has(r.id));
  if (t === 'tenants') {
    for (const [name, key] of [['payments', 'tenantId'], ['payment_claims', 'tenant_id'],
      ['complaints', 'tenantId'], ['invitations', 'tenant_id']]) {
      tables[name] = rowsOf(name).filter((r) => !ids.has(r[key]));
    }
    for (const h of rowsOf('room_history')) if (ids.has(h.tenant_id)) h.tenant_id = null;
  }
  if (t === 'payments') for (const c of rowsOf('payment_claims')) if (ids.has(c.payment_id)) c.payment_id = null;
}

type Result = { data: any; error: { message: string; code?: string } | null; count?: number };

class Query implements PromiseLike<Result> {
  private op: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private cols = '*';
  private returning = false;
  private head = false;
  private values: any;
  private tests: Array<(r: Row) => boolean> = [];
  private sorts: Array<{ k: string; asc: boolean; nullsFirst: boolean }> = [];
  private from = 0;
  private max = 1000;
  private one: '' | 'single' | 'maybe' = '';
  constructor(private t: string) {}

  select(cols = '*', opts: { head?: boolean } = {}) {
    this.cols = cols;
    this.returning = true;
    this.head = !!opts.head;
    return this;
  }
  insert(v: Row | Row[]) { this.op = 'insert'; this.values = Array.isArray(v) ? v : [v]; return this; }
  update(v: Row) { this.op = 'update'; this.values = v; return this; }
  delete() { this.op = 'delete'; return this; }
  private where(test: (r: Row) => boolean) { this.tests.push(test); return this; }
  eq(k: string, v: any) { return this.where((r) => same(r[k], v)); }
  neq(k: string, v: any) { return this.where((r) => r[k] !== null && r[k] !== undefined && !same(r[k], v)); }
  gt(k: string, v: any) { return this.where((r) => r[k] != null && !less(r[k], v) && !same(r[k], v)); }
  gte(k: string, v: any) { return this.where((r) => r[k] != null && !less(r[k], v)); }
  in(k: string, list: any[]) { return this.where((r) => list.some((v) => same(r[k], v))); }
  is(k: string, v: any) { return this.where((r) => (v === null ? r[k] == null : r[k] === v)); }
  not(k: string, op: string, v: any) {
    if (op !== 'is' || v !== null) throw new Error('Not in the demo.');
    return this.where((r) => r[k] != null);
  }
  private pattern(k: string, p: string, flags: string) {
    const re = new RegExp('^' + p.replace(/\\(.)|[%_]|[.*+?^${}()|[\]]/g, (m, esc) =>
      esc ? esc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : m === '%' ? '.*' : m === '_' ? '.' : '\\' + m) + '$', flags);
    return this.where((r) => r[k] != null && re.test(String(r[k])));
  }
  like(k: string, p: string) { return this.pattern(k, p, 's'); }
  ilike(k: string, p: string) { return this.pattern(k, p, 'is'); }
  or(text: string) {
    const parts: Array<(r: Row) => boolean> = [];
    const re = /(\w+)\.(is|neq|eq)\.("(?:\\.|[^"])*"|[^,]*)(?:,|$)/g;
    let used = 0;
    for (let m; used < text.length && (m = re.exec(text)); used += m[0].length) {
      const [, k, op, raw] = m;
      const v = raw[0] === '"' ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
      parts.push(op === 'is' ? (r) => r[k] == null : op === 'eq' ? (r) => same(r[k], v)
        : (r) => r[k] != null && !same(r[k], v));
    }
    if (used !== text.length) throw new Error('Not in the demo.');
    return this.where((r) => parts.some((p) => p(r)));
  }
  order(k: string, o: { ascending?: boolean; nullsFirst?: boolean } = {}) {
    const asc = o.ascending !== false;
    this.sorts.push({ k, asc, nullsFirst: o.nullsFirst ?? !asc });
    return this;
  }
  limit(n: number) { this.max = n; return this; }
  range(a: number, b: number) { this.from = a; this.max = b - a + 1; return this; }
  single() { this.one = 'single'; return this; }
  maybeSingle() { this.one = 'maybe'; return this; }

  private pick(r: Row): Row {
    if (this.cols === '*') return copy(r);
    return copy(Object.fromEntries(this.cols.split(',').map((c) => [c.trim(), r[c.trim()] ?? null])));
  }
  private compare = (a: Row, b: Row) => {
    for (const { k, asc, nullsFirst } of this.sorts) {
      const x = a[k], y = b[k];
      if (x == null || y == null) {
        if (x == null && y == null) continue;
        return (x == null) === nullsFirst ? -1 : 1;
      }
      if (x !== y) return less(x, y) === asc ? -1 : 1;
    }
    return 0;
  };
  private run(): Result {
    const found = () => rowsOf(this.t).filter((r) => this.tests.every((test) => test(r)));
    let rows: Row[];
    if (this.op === 'select') {
      rows = found();
      if (this.head) return { data: null, error: null, count: rows.length };
      rows = rows.sort(this.compare).slice(this.from, this.from + this.max);
    } else if (this.op === 'insert') {
      const before = [...rowsOf(this.t)];
      try {
        rows = this.values.map((v: Row) => insert(this.t, v));
      } catch (e) {
        tables[this.t] = before;
        throw e;
      }
    } else {
      if (!this.tests.length) throw new Error('A change needs a filter.');
      rows = found();
      if (this.op === 'delete') remove(this.t, rows);
      else for (const r of rows) {
        const next = { ...r, ...copy(this.values) };
        for (const k of Object.keys(next)) if (next[k] === undefined) next[k] = r[k];
        check(this.t, next);
        Object.assign(r, next);
      }
    }
    if (this.op !== 'select') save();
    if (!this.returning) return { data: null, error: null };
    if (this.one) {
      if (rows.length === 1) return { data: this.pick(rows[0]), error: null };
      if (!rows.length && this.one === 'maybe') return { data: null, error: null };
      return { data: null, error: { code: 'PGRST116', message: 'Expected one row.' } };
    }
    return { data: rows.map((r) => this.pick(r)), error: null };
  }
  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, bad?: ((e: any) => B | PromiseLike<B>) | null) {
    return Promise.resolve().then(() => {
      try {
        return this.run();
      } catch (e: any) {
        return { data: null, error: { message: e.message, code: e.code } };
      }
    }).then(ok, bad);
  }
}

/** The three database functions in the migrations. */
const FUNCTIONS: Record<string, (a: any) => any> = {
  create_pg(a) {
    const pg = insert('pgs', { public_code: a.p_code });
    try {
      insert('pg_members', { pg_id: pg.id, email: low(a.p_email).trim(), workos_user_id: a.p_user, role: 'owner' });
    } catch (e) {
      tables.pgs = rowsOf('pgs').filter((r) => r !== pg);
      throw e;
    }
    insert('settings', { ...a.p_settings, pg_id: pg.id });
    return pg.id;
  },
  issue_invoice(a) {
    const [y, m] = a.p_date.split('-').map(Number);
    const start = m < 4 ? y - 1 : y;
    const fy = `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
    const series = a.p_kind === 'rent' ? 'R' : a.p_kind === 'deposit_receipt' ? 'D' : 'F';
    const counter = rowsOf('invoice_counters').find((c) => c.pg_id === a.p_pg && c.series === series && c.fy === fy);
    const n = (counter?.last_number || 0) + 1;
    const made = insert('invoices', {
      pg_id: a.p_pg, tenant_id: a.p_tenant, kind: a.p_kind, number: `${series}/${fy}/${String(n).padStart(4, '0')}`,
      issued_on: a.p_date, billing_month: a.p_month, lines: a.p_lines, total: a.p_total, seller: a.p_seller, buyer: a.p_buyer,
    });
    if (counter) counter.last_number = n;
    else insert('invoice_counters', { pg_id: a.p_pg, series, fy, last_number: n });
    return copy(made);
  },
  waive_unpaid_month(a) {
    const mine = (t: string, key: string) => rowsOf(t).filter((r) => r.pg_id === a.p_pg && Number(r[key]) === a.p_tenant);
    const stays = mine('room_history', 'tenant_id').filter((h) => ['Stay', 'Transferred', 'Moved Out'].includes(h.event_type));
    const rents = new Map<string, number>();
    for (const h of stays) rents.set(h.billing_month, Math.max(rents.get(h.billing_month) || 0, Number(h.monthly_rent || 0)));
    const paid = new Map<string, number>();
    for (const p of mine('payments', 'tenantId')) {
      if ((p.type || 'Rent') !== 'Rent') continue;
      const month = p.billing_month || String(p.date).slice(0, 7);
      paid.set(month, (paid.get(month) || 0) + Number(p.amount));
    }
    if (rents.get(a.p_month) !== a.p_expected || paid.has(a.p_month)
      || mine('payment_claims', 'tenant_id').some((c) => c.billing_month === a.p_month && c.status === 'pending')
      || mine('invoices', 'tenant_id').some((i) => i.billing_month === a.p_month && i.status === 'issued')) return false;
    let credit = 0;
    for (const [month, rent] of rents) {
      if (rent <= 0 || month === a.p_month) continue;
      const extra = (paid.get(month) || 0) - rent;
      credit += month < a.p_month ? extra : Math.max(extra, 0);
    }
    if (credit > 0) return false;
    for (const h of stays) {
      if (h.billing_month !== a.p_month || !(h.monthly_rent > 0)) continue;
      Object.assign(h, { waived_rent: h.monthly_rent, waiver_reason: a.p_reason.trim(), monthly_rent: 0 });
    }
    return true;
  },
};

export function createClient() {
  return {
    from: (t: string) => new Query(t),
    async rpc(name: string, args: any): Promise<Result> {
      try {
        const data = FUNCTIONS[name](args);
        save();
        return { data, error: null };
      } catch (e: any) {
        return { data: null, error: { message: e.message, code: e.code } };
      }
    },
    storage: {
      from: () => ({
        async upload(path: string, bytes: Uint8Array, o: { contentType: string }) {
          files.set(path, `${URL.createObjectURL(new Blob([bytes as BlobPart], { type: o.contentType }))}#${path}`);
          return { error: null };
        },
        async createSignedUrls(paths: string[]) {
          return { data: paths.map((path) => ({ path, signedUrl: files.get(path) || null })), error: null };
        },
        async remove(paths: string[]) {
          for (const path of paths) files.delete(path);
          return { error: null };
        },
        async createSignedUrl(path: string) {
          const signedUrl = files.get(path);
          return signedUrl ? { data: { signedUrl }, error: null }
            : { data: null, error: { message: 'Gone after the page was refreshed.' } };
        },
      }),
    },
  };
}
