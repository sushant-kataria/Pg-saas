import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** What the owner types, kept as text until it is saved. */
export interface RoomTypeDraft { name: string; beds: string; bedRent: string; wholeRent: string }

export const draftsFrom = (types: any[]): RoomTypeDraft[] =>
  (types || []).map((t) => ({
    name: t.name, beds: String(t.beds), bedRent: String(t.bedRent), wholeRent: t.wholeRent == null ? '' : String(t.wholeRent),
  }));

/** For the server, which checks every value and says what is wrong. */
export const typesFrom = (drafts: RoomTypeDraft[]) =>
  drafts.map((d) => ({
    name: d.name.trim(), beds: Number(d.beds), bedRent: d.bedRent, wholeRent: Number(d.beds) > 1 && d.wholeRent !== '' ? d.wholeRent : null,
  }));

export const RoomTypesEditor: React.FC<{ value: RoomTypeDraft[]; onChange: (next: RoomTypeDraft[]) => void }> = ({ value, onChange }) => {
  const set = (i: number, patch: Partial<RoomTypeDraft>) => onChange(value.map((t, k) => (k === i ? { ...t, ...patch } : t)));
  return (
    <div className="space-y-3">
      {value.map((t, i) => {
        const shared = Number(t.beds) > 1;
        return (
          <fieldset key={i} className="rounded-2xl border border-border bg-card p-3 space-y-3">
            <legend className="sr-only">Room type {i + 1}</legend>
            <div className="flex items-end gap-2">
              <label className="flex-1 min-w-0 space-y-1 text-xs text-muted-foreground">Room type
                <Input required maxLength={40} placeholder="e.g. Double AC" value={t.name} onChange={(e) => set(i, { name: e.target.value })} />
              </label>
              <label className="w-20 space-y-1 text-xs text-muted-foreground">Beds
                <Input required type="number" inputMode="numeric" min={1} max={30} value={t.beds} onChange={(e) => set(i, { beds: e.target.value })} />
              </label>
              {value.length > 1 && (
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${t.name || 'this room type'}`}
                  onClick={() => onChange(value.filter((_, k) => k !== i))}><Trash2 className="size-4" /></Button>
              )}
            </div>
            <div className={shared ? 'grid grid-cols-2 gap-2' : ''}>
              <label className="space-y-1 text-xs text-muted-foreground block">{shared ? 'Rent per bed (₹)' : 'Monthly rent (₹)'}
                <Input required type="number" inputMode="numeric" min={0} value={t.bedRent} onChange={(e) => set(i, { bedRent: e.target.value })} />
              </label>
              {shared && (
                <label className="space-y-1 text-xs text-muted-foreground block">Whole room (₹)
                  <Input type="number" inputMode="numeric" min={0} value={t.wholeRent} onChange={(e) => set(i, { wholeRent: e.target.value })} />
                </label>
              )}
            </div>
          </fieldset>
        );
      })}
      <Button type="button" variant="outline" className="w-full rounded-xl"
        onClick={() => onChange([...value, { name: '', beds: '1', bedRent: '', wholeRent: '' }])}>
        <Plus className="size-4" /> Add another room type
      </Button>
    </div>
  );
};

export interface ChargesDraft { deposit: string; geyser: string; dueRule: 'joining' | 'first' }

export const ChargesFields: React.FC<{ value: ChargesDraft; onChange: (next: ChargesDraft) => void }> = ({ value, onChange }) => (
  <div className="space-y-4">
    <div className="grid grid-cols-2 gap-3">
      <label className="space-y-1 text-xs text-muted-foreground block">Security deposit (₹)
        <Input type="number" inputMode="numeric" min={0} value={value.deposit} onChange={(e) => onChange({ ...value, deposit: e.target.value })} />
      </label>
      <label className="space-y-1 text-xs text-muted-foreground block">Geyser per tenant (₹)
        <Input type="number" inputMode="numeric" min={0} value={value.geyser} onChange={(e) => onChange({ ...value, geyser: e.target.value })} />
      </label>
    </div>
    <p className="text-xs text-muted-foreground">Enter 0 for a charge you don't take. You can change the deposit for each tenant.</p>
    <div className="space-y-2">
      <Label>When is rent due?</Label>
      <div className="grid grid-cols-2 gap-2">
        {([['joining', 'On their joining date'], ['first', 'On the 1st']] as const).map(([key, label]) => (
          <button key={key} type="button" aria-pressed={value.dueRule === key} onClick={() => onChange({ ...value, dueRule: key })}
            className={`rounded-xl border px-3 py-3 text-sm font-medium ${value.dueRule === key ? 'border-primary bg-primary/10' : 'border-border text-muted-foreground'}`}>
            {label}
          </button>
        ))}
      </div>
    </div>
  </div>
);
