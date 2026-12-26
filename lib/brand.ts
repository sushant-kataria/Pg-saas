/** The product's own name, shown on sign-in screens and the owner's app. */
export const APP_NAME = 'KirayePay';

const KEY = 'pg_property_name';
const read = () => {
  try { return localStorage.getItem(KEY) || ''; } catch { return ''; }
};

/** The signed-in PG's own name. Updated by setPgName, and every screen reads the latest value. */
export let PG_NAME = read() || 'Your PG';

export function setPgName(name: string | null | undefined) {
  PG_NAME = name || 'Your PG';
  try {
    if (name) localStorage.setItem(KEY, name);
    else localStorage.removeItem(KEY);
  } catch { /* storage blocked: the name still shows until the app closes */ }
}

/** What tenants see for the person who checks payments. */
export const OWNER_NAME = 'the owner';
