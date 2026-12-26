import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { BottomSheet, BottomSheetBody, BottomSheetContent, BottomSheetFooter, BottomSheetHeader } from './ui/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { trackEvent } from '../lib/analytics';
import { apiRequest, invalidateTables } from '../lib/api';
import { loadRentRates, type RentRates } from '../lib/rent';
import { parseRoomNumbers } from '../lib/rooms';
import { useAuth } from '../context/AuthContext';

const EXAMPLES = ['101 to 110', 'A-1 to A-6', 'Terrace'];

/** Adds one room or many, with whatever numbers or names this PG uses. */
const AddRoomModal: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const { isDemo } = useAuth();
  const [rates, setRates] = useState<RentRates | null>(null);
  const [numbers, setNumbers] = useState('');
  const [type, setType] = useState('');
  const [floor, setFloor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setNumbers('');
    setFloor('');
    setError('');
    loadRentRates().then((r) => {
      setRates(r);
      setType((t) => (r.types.some((x) => x.name === t) ? t : r.types[0]?.name || ''));
    }).catch(() => setError('Could not load your room types. Close this and try again.'));
  }, [isOpen]);

  const parsed = useMemo(() => {
    try { return { rooms: parseRoomNumbers(numbers), problem: '' }; }
    catch (err: any) { return { rooms: [] as string[], problem: err.message as string }; }
  }, [numbers]);
  const chosen = rates?.types.find((t) => t.name === type);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !parsed.rooms.length) return;
    if (isDemo) { setError('Demo mode: rooms cannot be added.'); return; }
    setBusy(true);
    setError('');
    try {
      await apiRequest('/admin/rooms/bulk', {
        method: 'POST',
        body: JSON.stringify({ rooms: parsed.rooms.map((number) => ({ number, type, floor: floor.trim() })) }),
      });
      trackEvent('room_added');
      invalidateTables('rooms');
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Could not add the rooms.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <BottomSheetContent className="workspace-sheet">
        <BottomSheetHeader title="Add rooms" description="Use the numbers or names on your own doors." />
        <form onSubmit={save} className="flex flex-col min-h-0">
          <BottomSheetBody>
            {rates && rates.types.length === 0 ? (
              <p className="text-sm">Add a room type first, in <Link className="underline" to="/settings" onClick={onClose}>Settings</Link>.</p>
            ) : (
              <>
                <div className="space-y-2">
                  <Label htmlFor="room-numbers">Room numbers</Label>
                  <Textarea id="room-numbers" rows={3} value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="101, 102, A-2, Terrace" />
                  <p className="text-xs text-muted-foreground">Put a comma between rooms. "101 to 110" adds all ten.</p>
                  <div className="flex flex-wrap gap-2">
                    {EXAMPLES.map((x) => (
                      <button key={x} type="button" className="rounded-full border border-border px-3 py-1.5 text-xs"
                        onClick={() => setNumbers((n) => (n.trim() ? n.trim().replace(/,$/, '') + ', ' : '') + x)}>{x}</button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="room-type">Room type</Label>
                  <select id="room-type" value={type} onChange={(e) => setType(e.target.value)} className="w-full h-11 rounded-xl border border-border bg-background px-3 text-base">
                    {rates?.types.map((t) => <option key={t.name} value={t.name}>{t.name} · {t.beds} {t.beds === 1 ? 'bed' : 'beds'}</option>)}
                  </select>
                  {chosen && <p className="text-xs text-muted-foreground">₹{chosen.bedRent.toLocaleString('en-IN')} a month{chosen.beds > 1 ? ' per bed' : ''}. Add each room type separately.</p>}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="room-floor">Floor, if you want it</Label>
                  <Input id="room-floor" value={floor} maxLength={20} onChange={(e) => setFloor(e.target.value)} placeholder="e.g. 1 or Ground" />
                </div>
                {parsed.rooms.length > 0 && (
                  <div className="rounded-2xl bg-secondary p-3">
                    <p className="text-sm font-semibold">{parsed.rooms.length} {parsed.rooms.length === 1 ? 'room' : 'rooms'} to add</p>
                    <div className="mt-2 flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                      {parsed.rooms.map((r) => <span key={r} className="rounded-lg bg-card border border-border px-2 py-1 text-xs font-medium">{r}</span>)}
                    </div>
                  </div>
                )}
              </>
            )}
            {(parsed.problem || error) && <p role="alert" className="text-sm text-destructive">{parsed.problem || error}</p>}
          </BottomSheetBody>
          <BottomSheetFooter>
            <Button type="submit" className="w-full h-12 text-base" disabled={busy || !type || !parsed.rooms.length}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              {parsed.rooms.length > 1 ? `Add ${parsed.rooms.length} rooms` : 'Add room'}
            </Button>
          </BottomSheetFooter>
        </form>
      </BottomSheetContent>
    </BottomSheet>
  );
};

export default AddRoomModal;
