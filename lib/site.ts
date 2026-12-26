/** Settings for the public homepage. Each is a build setting; see README.md. */

/** Real sign-in and sign-up. Until it is on, those buttons say "Opening soon". The demo has its own stand-in. */
export const SIGNUP_OPEN = __DEMO__ || import.meta.env.VITE_SIGNUP_OPEN === '1';

/** The monthly price block. Off while the website is on Vercel's free plan, which is for non-commercial use. */
export const SHOW_PRICE = import.meta.env.VITE_SHOW_PRICE === '1';

export const MONTHLY_PRICE = '₹999';
export const DEMO_URL = 'https://kirayepay-demo.vercel.app';
