import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { BottomSheet, BottomSheetBody, BottomSheetContent, BottomSheetFooter, BottomSheetHeader } from './ui/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Invoice } from '../types';
import { apiRequest, invalidateTables } from '../lib/api';
import { drawInvoice, invoiceTitle, saveInvoicePdf } from '../lib/invoicePdf';

/** Shows one invoice as it will print. The owner can also cancel it. */
const InvoiceSheet: React.FC<{ invoice: Invoice; paid: number | null; canCancel?: boolean; onClose: () => void }> = ({ invoice, paid, canCancel, onClose }) => {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const picture = useMemo(() => {
    try { return drawInvoice(invoice, paid).toDataURL('image/png'); } catch { return ''; }
  }, [invoice, paid]);

  const run = async (work: () => Promise<unknown>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await work(); }
    catch (err: any) { setError(err?.message || fallback); }
    finally { setBusy(false); }
  };
  const cancel = () => run(async () => {
    await apiRequest(`/admin/invoices/${invoice.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
    invalidateTables('invoices');
    onClose();
  }, 'Could not cancel it.');

  return (
    <BottomSheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <BottomSheetContent className="workspace-sheet" desktopMaxWidth="sm:max-w-lg">
        <BottomSheetHeader title={invoiceTitle(invoice)} description={`${invoice.number} · ${invoice.buyer.name}`} />
        <BottomSheetBody>
          {picture
            ? <img src={picture} className="w-full rounded-xl border border-border" alt={`${invoiceTitle(invoice)} ${invoice.number} for ${invoice.buyer.name}, total ₹${Number(invoice.total).toLocaleString('en-IN')}`} />
            : <p className="text-sm">This phone cannot show a preview. You can still download the PDF.</p>}
          {invoice.status === 'cancelled' && <p className="text-sm">Cancelled: {invoice.cancel_reason}</p>}
          {canCancel && invoice.status === 'issued' && (asking ? (
            <div className="space-y-2">
              <label className="block text-sm space-y-1">Why are you cancelling it?
                <Input value={reason} maxLength={200} autoFocus onChange={(e) => setReason(e.target.value)} placeholder="e.g. Wrong amount" />
              </label>
              <p className="text-xs text-muted-foreground">Its number stays used and you can make a new one. Your tenant will no longer see this one.</p>
              <Button variant="outline" className="w-full text-destructive" disabled={busy || !reason.trim()} onClick={cancel}>Cancel this invoice</Button>
            </div>
          ) : <button type="button" className="text-sm underline text-muted-foreground" onClick={() => setAsking(true)}>Something wrong? Cancel it</button>)}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </BottomSheetBody>
        <BottomSheetFooter>
          <Button className="w-full h-12 text-base" disabled={busy} onClick={() => run(() => saveInvoicePdf(invoice, paid), 'Could not make the PDF. Please try again.')}>
            <Download className="size-4" /> Download PDF
          </Button>
        </BottomSheetFooter>
      </BottomSheetContent>
    </BottomSheet>
  );
};

export default InvoiceSheet;
