import React, { useState } from 'react';
import type { Tenant } from '../types';
import { apiRequest, invalidateTables } from '../lib/api';

const METHODS = ['Cash', 'UPI', 'Bank transfer'];
const field = 'w-full rounded-lg border border-border bg-background p-3 text-foreground';
const rupees = (n: unknown) => '₹' + Number(n || 0).toLocaleString('en-IN');

function MethodPicker({ value, onChange, verb }: { value: string; onChange: (m: string) => void; verb: string }) {
  return <select required className={field} value={value} aria-label={`${verb} by`} onChange={e => onChange(e.target.value)}>
    <option value="">{verb} by…</option>
    {METHODS.map(m => <option key={m} value={m}>{verb} by {m}</option>)}
  </select>;
}

/** The deposit taken at joining. Enter 0 when this PG takes none. */
export function DepositFields({ amount, onAmount, method, onMethod }: {
  amount: string; onAmount: (v: string) => void; method: string; onMethod: (v: string) => void;
}) {
  return <div className="space-y-2 rounded-xl bg-secondary p-3 text-sm">
    <label className="block space-y-2">
      <strong>Refundable security deposit (₹)</strong>
      <input type="number" inputMode="numeric" min="0" required className={field} value={amount}
        onChange={e => onAmount(e.target.value)}/>
    </label>
    {Number(amount) > 0
      ? <MethodPicker value={method} onChange={onMethod} verb="Received"/>
      : <p className="text-xs text-muted-foreground">No deposit will be recorded.</p>}
    <p className="text-xs text-muted-foreground">Kept separate from rent. Enter only what you have received.</p>
  </div>;
}

const day = (s: string) => new Date(s).toLocaleDateString('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric'
});

export function SecurityDeposit({ tenant, onUpdated }: { tenant: Tenant; onUpdated?: (t: Tenant) => void }) {
  const [method, setMethod] = useState('');
  const [deduction, setDeduction] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (tenant.deposit_amount == null) return null;
  const amount = Number(tenant.deposit_amount);
  if (!amount) return <p className="text-sm text-muted-foreground">No security deposit recorded</p>;
  const due = tenant.status === 'Left' && !tenant.deposit_refunded_at;
  const cut = Number(deduction) || 0;
  const back = amount - cut;
  const kept = Number(tenant.deposit_deduction || 0);
  const ready = back >= 0 && cut >= 0 && (cut === 0 || reason.trim()) && (back === 0 || method);
  async function record() {
    if (!due || !ready || busy || !onUpdated) return;
    setBusy(true);
    setError('');
    try {
      const result = await apiRequest<{ tenant: Tenant }>(`/admin/tenants/${tenant.id}/deposit-refund`, {
        method: 'POST', body: JSON.stringify({ method, deduction: cut, reason: reason.trim() })
      });
      onUpdated(result.tenant);
      invalidateTables('tenants','applications');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record the refund.');
    } finally { setBusy(false); }
  }
  return <section className="paper space-y-2 text-sm" aria-label="Security deposit">
    <div className="flex justify-between gap-2 font-semibold"><span>Security deposit</span><span>{rupees(amount)}</span></div>
    <p className="font-medium">{tenant.deposit_refunded_at
      ? kept ? `${rupees(amount - kept)} returned, ${rupees(kept)} kept` : 'Refunded in full'
      : due ? 'Refund due' : 'Held · Refundable at move-out'}</p>
    {kept > 0 && <p>Kept for: {tenant.deposit_deduction_reason}</p>}
    {tenant.deposit_received_at && <p>Received {day(tenant.deposit_received_at)} · {tenant.deposit_method}</p>}
    {tenant.deposit_refunded_at && <p>Settled {day(tenant.deposit_refunded_at)}{amount > kept ? ` · ${tenant.deposit_refund_method}` : ''}</p>}
    {due && onUpdated && <div className="space-y-2">
      <label className="block space-y-1"><span>Amount to keep (₹), if any</span>
        <input type="number" inputMode="numeric" min="0" max={amount} placeholder="0" className={field} value={deduction}
          onChange={e => setDeduction(e.target.value)}/></label>
      {cut > 0 && <label className="block space-y-1"><span>Reason, shown to the tenant</span>
        <input className={field} maxLength={120} placeholder="e.g. Broken window" value={reason}
          onChange={e => setReason(e.target.value)}/></label>}
      {back > 0 && <MethodPicker value={method} onChange={setMethod} verb="Returned"/>}
      <p className="text-xs text-muted-foreground">Record this only after you have returned the money. It does not send any.</p>
      <button type="button" className="w-full rounded-xl bg-primary p-3 text-primary-foreground disabled:opacity-50"
        disabled={busy || !ready} onClick={record}>{busy ? 'Saving…' : `Confirm ${rupees(Math.max(0, back))} returned`}</button>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>}
  </section>;
}
