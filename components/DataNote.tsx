import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { DATA_PROTECTION_SHORT } from '../lib/dataProtection';

/** The short data protection note on the sign-up screens. The demo keeps nothing, so it has none. */
const DataNote: React.FC = () => __DEMO__ ? null : (
  <section aria-labelledby="data-note" className="flex gap-3 rounded-2xl bg-lavender text-lavender-foreground p-4 text-sm text-left">
    <ShieldCheck className="size-5 shrink-0" aria-hidden />
    <div>
      <h2 id="data-note" className="font-semibold">How your data is protected</h2>
      <ul className="mt-1 list-disc pl-4 space-y-1">{DATA_PROTECTION_SHORT.map((t) => <li key={t}>{t}</li>)}</ul>
    </div>
  </section>
);

export default DataNote;
