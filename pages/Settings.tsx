import { PG_NAME, setPgName } from '../lib/brand';
import React, { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { SettingsData } from '../types';
import { trackEvent } from '../lib/analytics';
import { apiRequest, invalidateTables } from '../lib/api';
import { loadRentRates } from '../lib/rent';
import { ChargesDraft, ChargesFields, RoomTypeDraft, RoomTypesEditor, draftsFrom, typesFrom } from '../components/PgSetupFields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent } from '@/components/ui/card';
import { toast, confirmDialog } from '../lib/toast';

const Settings: React.FC = () => {
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [rentChanges, setRentChanges] = useState<Array<{ id: number; name: string; from: number; to: number }> | null>(null);
  const [rentBusy, setRentBusy] = useState(false);
  const [rentMessage, setRentMessage] = useState('');
  const [types, setTypes] = useState<RoomTypeDraft[]>([]);
  const [charges, setCharges] = useState<ChargesDraft>({ deposit: '0', geyser: '0', dueRule: 'joining' });
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);

  const previewRentUpdate = async () => {
    setRentBusy(true);
    setRentMessage('');
    try {
      const res = await apiRequest<{ changed: Array<{ id: number; name: string; from: number; to: number }> }>(
        '/admin/rent/recalculate?preview=1',
        { method: 'POST', body: '{}' }
      );
      setRentChanges(res?.changed || []);
    } catch (err: any) {
      setRentMessage(err?.message || 'Could not check rents.');
    } finally {
      setRentBusy(false);
    }
  };

  const applyRentUpdate = async () => {
    if (!rentChanges || rentChanges.length === 0) return;
    if (!(await confirmDialog(`Change the rent for ${rentChanges.length} tenant(s) from next month?`, { confirmLabel: 'Change rent' }))) return;
    setRentBusy(true);
    try {
      const res = await apiRequest<{ changed: unknown[] }>('/admin/rent/recalculate', { method: 'POST', body: '{}' });
      setRentMessage(`Updated ${res?.changed?.length ?? 0} tenant(s). The new rents start next month.`);
      setRentChanges(null);
      invalidateTables('tenants');
    } catch (err: any) {
      setRentMessage(err?.message || 'Could not update rents.');
    } finally {
      setRentBusy(false);
    }
  };

  const show = (data: SettingsData) => {
    setSettings(data);
    setTypes(draftsFrom(data.room_types));
    setCharges({ deposit: String(data.default_deposit ?? 0), geyser: String(data.geyser_charge ?? 0), dueRule: data.rent_due_rule });
  };

  useEffect(() => {
    apiRequest<{ data: SettingsData | null }>('/admin/table?name=settings')
      .then((res) => { if (res?.data) show(res.data); else setLoadError(true); })
      .catch(() => setLoadError(true));
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings || saving) return;
    setSaving(true);
    try {
      const res = await apiRequest<{ settings: SettingsData }>('/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          ...settings,
          room_types: typesFrom(types),
          geyser_charge: Number(charges.geyser) || 0,
          default_deposit: Number(charges.deposit) || 0,
          rent_due_rule: charges.dueRule,
        }),
      });
      if (res?.settings) {
        show(res.settings);
        setPgName(res.settings.pgName);
      }
      loadRentRates(true).catch(() => {});
      invalidateTables('settings', 'rooms');
      setRentChanges(null);
      trackEvent('settings_saved');
      toast.success('Settings saved');
    } catch (err: any) {
      toast(err?.message || 'Could not save your settings');
    } finally {
      setSaving(false);
    }
  };

  if (loadError) return <p role="alert" className="p-6">Could not load your settings. Please refresh to try again.</p>;
  if (!settings) return <div className="p-10 text-center text-muted-foreground">Loading settings...</div>;

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div className="figure sage">
        <span className="kicker">Property and account</span>
        <h1>Settings</h1>
        <small>{settings.pgName || PG_NAME}</small>
      </div>
        <form onSubmit={handleSave} className="space-y-3">
          <details className="paper space-y-4"><summary className="text-base font-semibold cursor-pointer">Property details</summary>
          <div className="space-y-2">
            <Label>PG Name</Label>
            <Input
              type="text"
              value={settings.pgName}
              onChange={e => setSettings({...settings, pgName: e.target.value})}
            />
          </div>

          <div className="space-y-2">
            <Label>Address</Label>
            <Textarea
              value={settings.address}
              onChange={e => setSettings({...settings, address: e.target.value})}
              rows={3}
            />
          </div>

          </details>
          <details className="paper space-y-4"><summary className="text-base font-semibold cursor-pointer">Manager contact</summary>
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="space-y-2">
                <Label>Manager Name</Label>
                <Input
                type="text"
                value={settings.managerName}
                onChange={e => setSettings({...settings, managerName: e.target.value})}
                />
            </div>
            <div className="space-y-2">
                <Label>Manager Phone</Label>
                <Input
                type="text"
                value={settings.managerPhone}
                onChange={e => setSettings({...settings, managerPhone: e.target.value})}
                />
            </div>
          </div>

          </details>
          <details className="paper space-y-4"><summary className="text-base font-semibold cursor-pointer">Room types and rent</summary>
            <p className="text-xs text-muted-foreground">Each tenant's rent is worked out from these, unless they have a custom rent.</p>
            <RoomTypesEditor value={types} onChange={setTypes} />
          </details>
          <details className="paper space-y-4"><summary className="text-base font-semibold cursor-pointer">Deposit, geyser and due date</summary>
            <ChargesFields value={charges} onChange={setCharges} />
          </details>
          <details className="paper space-y-4"><summary className="text-base font-semibold cursor-pointer">Invoice details</summary>
            <p className="text-xs text-muted-foreground">All optional. They go on new invoices only.</p>
            {([
              ['gstin', 'GSTIN', 'Only if your PG is registered for GST. Check with your CA which invoice you need.', 15],
              ['pan', 'PAN', 'Tenants may ask for it when they claim HRA.', 10],
              ['sac_code', 'SAC code', 'Your CA can tell you this if you are registered for GST.', 8],
            ] as const).map(([key, label, help, max]) => (
              <div key={key} className="space-y-1">
                <Label htmlFor={key}>{label}</Label>
                <Input id={key} maxLength={max} value={settings[key] || ''} onChange={e => setSettings({ ...settings, [key]: e.target.value.toUpperCase() })} />
                <p className="text-xs text-muted-foreground">{help}</p>
              </div>
            ))}
            <div className="space-y-1">
              <Label htmlFor="invoice_note">Note at the bottom</Label>
              <Textarea id="invoice_note" rows={2} maxLength={300} value={settings.invoice_note || ''} onChange={e => setSettings({ ...settings, invoice_note: e.target.value })} />
            </div>
          </details>
          <div>
             <Button className="h-12 rounded-2xl w-full" type="submit" disabled={saving}>
                <Save className="size-4" />
                Save Changes
             </Button>
          </div>
        </form>

      <details className="paper space-y-4"><summary className="font-semibold cursor-pointer">Apply rates to tenants</summary>
          <div>

            <p className="text-xs text-muted-foreground">
              After you change the rates, check which tenants' rent would change. Tenants with a custom rent are left alone.
              This month's dues stay as they are, and the new rents start next month.
            </p>
          </div>
          {rentMessage && <p className="text-xs text-muted-foreground">{rentMessage}</p>}
          {rentChanges && (
            rentChanges.length === 0 ? (
              <p className="text-xs text-muted-foreground">Everyone's rent already matches the rates.</p>
            ) : (
              <ul className="text-xs space-y-1 max-h-48 overflow-y-auto">
                {rentChanges.map((c) => (
                  <li key={c.id}>
                    {c.name}: ₹{c.from.toLocaleString('en-IN')} to ₹{c.to.toLocaleString('en-IN')}
                  </li>
                ))}
              </ul>
            )
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={previewRentUpdate} disabled={rentBusy}>
              Check rents
            </Button>
            {rentChanges && rentChanges.length > 0 && (
              <Button type="button" onClick={applyRentUpdate} disabled={rentBusy}>
                Update {rentChanges.length} rent(s) from next month
              </Button>
            )}
          </div>
      </details>
    </div>
  );
};

export default Settings;
