/** What a PG pays KirayePay. The website and the server both read prices from here. */
export type PlanId = "monthly" | "yearly";

export const PLANS: Record<PlanId, { name: string; rupees: number; per: string; months: number }> = {
  monthly: { name: "Monthly", rupees: 999, per: "month", months: 1 },
  yearly: { name: "Yearly", rupees: 10000, per: "year", months: 12 },
};

/** The seller's name in the payment window. Change it to the registered company name once that is settled. */
export const SELLER_NAME = "KirayePay";

/** Shown under the plans, such as "Prices include GST." Empty until that is settled. */
export const TAX_NOTE = "";

export const YEARLY_SAVING = PLANS.monthly.rupees * 12 - PLANS.yearly.rupees;

export const isPlan = (value: unknown): value is PlanId => value === "monthly" || value === "yearly";

export const rupees = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;
