/**
 * What goes on a rent invoice, a deposit receipt and a deposit refund note.
 * The seller and buyer are copied onto each one, so old papers keep the details of that day.
 */
export const INVOICE_KINDS = ["rent", "deposit_receipt", "deposit_refund"] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];

export interface InvoiceLine {
  label: string;
  amount: number;
}

/** Above this monthly rent per person, hostel and PG rent can carry GST. Not worked out here. */
export const GST_FREE_RENT_LIMIT = 20_000;

export function sellerOf(s: any) {
  return {
    name: s.pgName,
    address: s.address || "",
    phone: s.managerPhone || "",
    gstin: s.gstin || null,
    pan: s.pan || null,
    sac: s.sac_code || null,
    note: s.invoice_note || null,
  };
}

export function buyerOf(t: any, room?: string | null) {
  return {
    name: t.name,
    phone: t.phone || "",
    room: room || t.roomNumber || "",
    address: t.home_address || t.address || "",
  };
}

/** Shows the geyser as its own line only when the two parts really add up to what was charged. */
export function rentLines(charge: number, base: number | null, geyser: number): InvoiceLine[] {
  if (geyser > 0 && base !== null && base + geyser === charge) {
    return [
      { label: "Room rent", amount: base },
      { label: "Geyser", amount: geyser },
    ];
  }
  return [{ label: "Room rent", amount: charge }];
}

export function depositLines(t: any, kind: InvoiceKind): InvoiceLine[] {
  const amount = Number(t.deposit_amount || 0);
  if (kind === "deposit_receipt") return [{ label: "Refundable security deposit", amount }];
  const cut = Number(t.deposit_deduction || 0);
  return [
    { label: "Security deposit held", amount },
    ...(cut > 0 ? [{ label: `Less: ${t.deposit_deduction_reason}`, amount: -cut }] : []),
  ];
}
