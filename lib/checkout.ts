import { SELLER_NAME } from '../supabase/functions/pg-api/plans';

/** Opens the payment company's own window. What it reports is only a hint: the server checks the payment. */
export interface PlanOrder { gateway: string; key: string; orderId: string; amount: number; currency: string; plan: string }

const loadScript = (src: string) => new Promise<void>((done, fail) => {
  if (document.querySelector(`script[src="${src}"]`)) return done();
  const s = document.createElement('script');
  s.src = src;
  s.onload = () => done();
  s.onerror = () => { s.remove(); fail(new Error('The payment window could not load. Check your connection and try again.')); };
  document.head.append(s);
});

/** True when the person finished the payment steps, false when they closed the window. */
export async function openCheckout(order: PlanOrder): Promise<boolean> {
  if (order.gateway !== 'razorpay') throw new Error('Update the app to pay.');
  await loadScript('https://checkout.razorpay.com/v1/checkout.js');
  return new Promise((done) => {
    new (window as any).Razorpay({
      key: order.key, order_id: order.orderId, amount: order.amount, currency: order.currency,
      name: SELLER_NAME, description: `${order.plan === 'yearly' ? 'Yearly' : 'Monthly'} plan for one PG`,
      theme: { color: '#00806E' },
      handler: () => done(true),
      modal: { ondismiss: () => done(false) },
    }).open();
  });
}
