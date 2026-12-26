import type { Invoice, Payment } from '../types';

const rupees = (n: unknown) => {
  const v = Number(n || 0);
  return (v < 0 ? '-₹' : '₹') + Math.abs(v).toLocaleString('en-IN');
};
const day = (s: string) => new Date(s.slice(0, 10) + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
export const monthName = (ym?: string | null) => ym
  ? new Date(ym + '-01T12:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : '';

export function invoiceTitle(inv: Pick<Invoice, 'kind' | 'seller'>) {
  if (inv.kind === 'deposit_receipt') return 'Security deposit receipt';
  if (inv.kind === 'deposit_refund') return 'Deposit refund note';
  return inv.seller.gstin ? 'Bill of supply' : 'Rent invoice';
}

/** Rent recorded against an invoice's month. Deposits are settled in full when recorded. */
export function paidOn(inv: Invoice, payments: Payment[]) {
  if (inv.kind !== 'rent') return null;
  return payments
    .filter((p: any) => Number(p.tenantId) === Number(inv.tenant_id) && p.billing_month === inv.billing_month && (p.type || 'Rent') === 'Rent')
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);
}

const W = 1240, H = 1754, M = 96;

/**
 * Draws the paper on a canvas with the phone's own fonts, so ₹ and names in any script survive.
 * The screen preview and the PDF use this same picture.
 */
export function drawInvoice(inv: Invoice, paid: number | null): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  const dark = '#04302A', green = '#00806E', grey = '#5B6B66';
  const text = (s: string, x: number, y: number, font: string, color = dark, align: CanvasTextAlign = 'left', max?: number) => {
    ctx.font = font + ' system-ui, sans-serif';
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(s, x, y, max);
  };
  const wrap = (s: string, x: number, y: number, max: number, font: string, step: number, lines: number, color = grey) => {
    ctx.font = font + ' system-ui, sans-serif';
    let line = '', used = 0;
    const words = s.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      const next = line ? line + ' ' + words[i] : words[i];
      if (line && ctx.measureText(next).width > max) {
        if (used === lines - 1) { line += '…'; break; }
        text(line, x, y + used++ * step, font, color, 'left', max);
        line = words[i];
      } else line = next;
    }
    if (line) text(line, x, y + used++ * step, font, color, 'left', max);
    return y + used * step;
  };
  const rule = (y: number) => { ctx.fillStyle = '#D9E3E0'; ctx.fillRect(M, y, W - 2 * M, 2); };

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = green;
  ctx.fillRect(0, 0, W, 18);

  const s = inv.seller;
  text(s.name, M, 140, 'bold 50px', dark, 'left', 640);
  let y = wrap(s.address, M, 190, 600, '28px', 38, 3);
  if (s.phone) { text(s.phone, M, y, '28px', grey); y += 38; }
  if (s.gstin) { text('GSTIN ' + s.gstin, M, y, '28px', grey); y += 38; }
  if (s.pan) { text('PAN ' + s.pan, M, y, '28px', grey); y += 38; }
  text(invoiceTitle(inv), W - M, 140, 'bold 38px', green, 'right', 420);
  text(inv.number, W - M, 190, 'bold 30px', dark, 'right');
  text(day(inv.issued_on), W - M, 230, '28px', grey, 'right');
  if (inv.billing_month) text('Rent for ' + monthName(inv.billing_month), W - M, 270, '28px', grey, 'right');

  y = Math.max(y, 380) + 20;
  rule(y);
  y += 60;
  text(inv.kind === 'deposit_refund' ? 'Returned to' : inv.kind === 'deposit_receipt' ? 'Received from' : 'Billed to', M, y, '26px', grey);
  y += 48;
  text(inv.buyer.name, M, y, 'bold 38px', dark, 'left', W - 2 * M);
  y += 44;
  const contact = [inv.buyer.room && 'Room ' + inv.buyer.room, inv.buyer.phone].filter(Boolean).join('  ·  ');
  if (contact) { text(contact, M, y, '28px', grey, 'left', W - 2 * M); y += 40; }
  if (inv.buyer.address) y = wrap(inv.buyer.address, M, y, W - 2 * M, '28px', 38, 2);

  y += 40;
  ctx.fillStyle = '#EAF5F2';
  ctx.fillRect(M, y, W - 2 * M, 66);
  text('Description', M + 24, y + 43, 'bold 28px');
  text('Amount', W - M - 24, y + 43, 'bold 28px', dark, 'right');
  y += 66;
  for (const line of inv.lines) {
    y += 56;
    text(line.label, M + 24, y, '32px', dark, 'left', 760);
    text(rupees(line.amount), W - M - 24, y, '32px', dark, 'right');
    y += 24;
    rule(y);
  }
  if (s.sac && inv.kind === 'rent') { y += 44; text('SAC ' + s.sac, M + 24, y, '26px', grey); }
  y += 80;
  text(inv.kind === 'deposit_refund' ? 'Returned' : inv.kind === 'deposit_receipt' ? 'Received' : 'Total', M + 24, y, 'bold 36px');
  text(rupees(inv.total), W - M - 24, y, 'bold 50px', green, 'right');
  if (paid !== null && inv.status === 'issued') {
    const today = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
    y += 64;
    text('Paid as of ' + today, M + 24, y, '30px', grey);
    text(rupees(paid), W - M - 24, y, '30px', grey, 'right');
    y += 50;
    text('Still to pay', M + 24, y, 'bold 30px');
    text(rupees(Math.max(0, inv.total - paid)), W - M - 24, y, 'bold 30px', dark, 'right');
  }
  y += 70;
  if (inv.kind === 'deposit_receipt') y = wrap('This deposit is refundable and is kept separate from rent.', M, y, W - 2 * M, '28px', 38, 2);
  if (s.note) wrap(s.note, M, y + 20, W - 2 * M, '28px', 38, 4);
  rule(H - 130);
  text('Made on a computer, so it needs no signature.', M, H - 80, '24px', grey);
  text('KirayePay', W - M, H - 80, 'bold 24px', green, 'right');

  if (inv.status === 'cancelled') {
    ctx.save();
    ctx.translate(W / 2, H / 2 + 180);
    ctx.rotate(-0.35);
    ctx.globalAlpha = 0.22;
    text('CANCELLED', 0, 0, 'bold 170px', '#B91C1C', 'center');
    ctx.restore();
  }
  return canvas;
}

export async function saveInvoicePdf(inv: Invoice, paid: number | null) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
  pdf.addImage(drawInvoice(inv, paid), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
  pdf.save(`${invoiceTitle(inv)} ${inv.number.replace(/\//g, '-')}.pdf`);
}
