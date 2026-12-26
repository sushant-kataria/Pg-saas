import React, { useMemo, useState } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageSkeleton } from '@/components/ui/skeleton';
import InvoiceSheet from '../components/InvoiceSheet';
import { useSupabase } from '../hooks/useSupabase';
import type { Invoice, Payment, Tenant } from '../types';
import { apiRequest, invalidateTables } from '../lib/api';
import { invoiceTitle, monthName, paidOn } from '../lib/invoicePdf';
import { indiaMonth } from '../supabase/functions/pg-api/dates';

const rupees = (n: unknown) => '₹' + Number(n || 0).toLocaleString('en-IN');
type Made = { created: Invoice[]; skipped: Array<{ tenantId: number; name: string; reason: string }> };

const Invoices: React.FC = () => {
  const { data: invoices, loading } = useSupabase<Invoice>('invoices');
  const { data: tenants } = useSupabase<Tenant>('tenants');
  const { data: payments } = useSupabase<Payment>('payments');
  const [tab, setTab] = useState<'rent' | 'deposit'>('rent');
  const [month, setMonth] = useState(indiaMonth());
  const [open, setOpen] = useState<Invoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [skipped, setSkipped] = useState<Made['skipped']>([]);

  const shown = useMemo(() => invoices.filter((i) => tab === 'rent' ? i.kind === 'rent' && i.billing_month === month : i.kind !== 'rent'), [invoices, tab, month]);
  const live = (kind: Invoice['kind']) => new Set(invoices.filter((i) => i.kind === kind && i.status === 'issued').map((i) => Number(i.tenant_id)));
  const receiptsDue = tenants.filter((t) => Number(t.deposit_amount) > 0 && t.status !== 'Left' && !live('deposit_receipt').has(Number(t.id)));
  const refundsDue = tenants.filter((t) => Number(t.deposit_amount) > 0 && t.deposit_refunded_at && !live('deposit_refund').has(Number(t.id)));

  const make = async (body: object, thing: string) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setSkipped([]);
    try {
      const res = await apiRequest<Made>('/admin/invoices', { method: 'POST', body: JSON.stringify(body) });
      const n = res.created.length;
      setMessage(n ? `${n} ${thing}${n === 1 ? '' : 's'} made.` : 'Nothing new to make.');
      setSkipped(res.skipped);
      if (res.created.length === 1) setOpen(res.created[0]);
    } catch (err: any) {
      setMessage(err?.message || 'Could not make the invoices.');
    } finally {
      invalidateTables('invoices');
      setBusy(false);
    }
  };
  const switchTo = (next: typeof tab) => { setTab(next); setMessage(''); setSkipped([]); };

  if (loading) return <PageSkeleton cards={1} rows={5} />;

  const deposits = [
    { list: receiptsDue, kind: 'deposit_receipt', word: 'receipt', title: 'Deposits with no receipt yet' },
    { list: refundsDue, kind: 'deposit_refund', word: 'refund note', title: 'Refunds with no note yet' },
  ];

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div>
        <h1>Invoices</h1>
        <p className="text-sm text-muted-foreground mt-1">Each one carries your PG's name, address and its own number.</p>
      </div>
      <div className="grid grid-cols-2 p-1 rounded-full bg-secondary border border-border">
        {([['rent', 'Rent'], ['deposit', 'Security deposits']] as const).map(([key, label]) => (
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => switchTo(key)}
            className={`h-10 rounded-full text-sm ${tab === key ? 'bg-card font-semibold' : 'text-muted-foreground'}`}>{label}</button>
        ))}
      </div>

      {tab === 'rent' ? (
        <div className="paper space-y-3">
          <label className="flex items-center justify-between gap-3 text-sm font-medium">Month
            <input type="month" value={month} max={indiaMonth()} onChange={(e) => { if (e.target.value) { setMonth(e.target.value); setMessage(''); setSkipped([]); } }}
              className="h-11 rounded-xl border border-border bg-background px-3" />
          </label>
          <Button className="w-full h-12 text-base" disabled={busy} onClick={() => make({ kind: 'rent', month }, 'invoice')}>
            {busy && <Loader2 className="size-4 animate-spin" />} Make {monthName(month)} invoices
          </Button>
          <p className="text-xs text-muted-foreground">One for every tenant charged rent that month. Tenants who already have one are left alone.</p>
        </div>
      ) : deposits.filter((d) => d.list.length > 0).map((d) => (
        <div key={d.kind} className="paper space-y-2">
          <b>{d.title}</b>
          {d.list.map((t) => (
            <div key={t.id} className="flex items-center justify-between gap-3">
              <span className="min-w-0"><span className="block truncate font-medium">{t.name}</span>
                <small className="text-muted-foreground">{rupees(t.deposit_amount)}{t.roomNumber ? ` · Room ${t.roomNumber}` : ''}</small></span>
              <Button variant="outline" disabled={busy} onClick={() => make({ kind: d.kind, tenantIds: [Number(t.id)] }, d.word)}>Make {d.word}</Button>
            </div>
          ))}
        </div>
      ))}

      {message && <p role="status" className="text-sm font-medium">{message}</p>}
      {skipped.length > 0 && <ul className="text-sm space-y-1">{skipped.map((s) => <li key={s.tenantId}><b>{s.name}:</b> {s.reason}</li>)}</ul>}

      <section className="paper" aria-label="Invoices made">
        {shown.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">{tab === 'rent' ? `No invoices for ${monthName(month)} yet.` : 'No deposit receipts yet.'}</p>
        ) : shown.map((inv) => {
          const paid = paidOn(inv, payments);
          const left = paid === null ? 0 : Math.max(0, inv.total - paid);
          const note = inv.status === 'cancelled' ? 'Cancelled' : paid === null ? '' : left === 0 ? 'Paid' : `${rupees(left)} left`;
          return (
            <button key={inv.id} type="button" onClick={() => setOpen(inv)} className="entry w-full text-left">
              <span className="min-w-0 flex-1"><b className="block truncate">{inv.buyer.name}</b>
                <small>{inv.kind === 'rent' ? `Room ${inv.buyer.room}` : invoiceTitle(inv)} · {inv.number}</small></span>
              <span className="text-right"><b className={inv.status === 'cancelled' ? 'line-through' : ''}>{rupees(inv.total)}</b>{note && <small>{note}</small>}</span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          );
        })}
      </section>
      {open && <InvoiceSheet invoice={open} paid={paidOn(open, payments)} canCancel onClose={() => setOpen(null)} />}
    </div>
  );
};

export default Invoices;
