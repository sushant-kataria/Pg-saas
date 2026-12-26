import { apiRequest } from './api';
import {
  type Occupancy, type RoomType, baseRentFor, canTakeWhole, findRoomType,
} from '../supabase/functions/pg-api/rent-rules';

export type { Occupancy, RoomType };
export { canTakeWhole, findRoomType };
export { compareRoomNumbers } from '../supabase/functions/pg-api/rent-rules';

/** This PG's own room types and charges, from Settings. */
export interface RentRates {
  types: RoomType[];
  geyser: number;
  deposit: number;
}

export const NO_RATES: RentRates = { types: [], geyser: 0, deposit: 0 };

export interface RentChoice {
  occupancy: Occupancy;
  usesGeyser: boolean;
  /** Empty string means "use the rates". */
  customRent: string;
}

export const NEW_RENT_CHOICE: RentChoice = { occupancy: 'bed', usesGeyser: false, customRent: '' };

let cachedRates: Promise<RentRates> | null = null;

/** Forget the rates, when they change or someone else signs in. */
export function clearRentRates() {
  cachedRates = null;
}

/** Loads the rates from settings once per page load. */
export function loadRentRates(force = false): Promise<RentRates> {
  if (!cachedRates || force) {
    cachedRates = apiRequest<{ data: any }>('/admin/table?name=settings')
      .then((res) => ({
        types: res?.data?.room_types || [],
        geyser: Number(res?.data?.geyser_charge) || 0,
        deposit: Number(res?.data?.default_deposit) || 0,
      }))
      .catch((err) => {
        cachedRates = null;
        throw err;
      });
  }
  return cachedRates;
}

/** The rent the rates give, or null when the room type is unknown. Ignores any custom rent. */
export function ratedRent(roomType: string | undefined | null, choice: RentChoice, rates: RentRates): number | null {
  const base = baseRentFor(findRoomType(rates.types, roomType), choice.occupancy);
  return base === null ? null : base + (choice.usesGeyser ? rates.geyser : 0);
}

/** The rent this tenant will pay: the custom rent when set, otherwise the rates. */
export function finalRent(roomType: string | undefined | null, choice: RentChoice, rates: RentRates): number | null {
  if (choice.customRent.trim() !== '' && Number.isFinite(Number(choice.customRent))) {
    return Number(choice.customRent);
  }
  return ratedRent(roomType, choice, rates);
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** "Bed in Double room ₹4,500 + geyser ₹300" */
export function describeRent(roomType: string | undefined | null, choice: RentChoice, rates: RentRates): string {
  if (choice.customRent.trim() !== '') return 'Custom rent';
  const type = findRoomType(rates.types, roomType);
  const base = baseRentFor(type, choice.occupancy);
  if (!type || base === null) return '';
  const label =
    type.beds === 1 ? `${type.name} room`
    : choice.occupancy === 'whole_room' && canTakeWhole(type) ? `Whole ${type.name} room`
    : `Bed in ${type.name} room`;
  return choice.usesGeyser ? `${label} ${inr(base)} + geyser ${inr(rates.geyser)}` : `${label} ${inr(base)}`;
}

export function choiceFromTenant(t: any): RentChoice {
  return {
    occupancy: t?.occupancy === 'whole_room' ? 'whole_room' : 'bed',
    usesGeyser: Boolean(t?.uses_geyser),
    customRent:
      t?.rent_override !== null && t?.rent_override !== undefined ? String(t.rent_override) : '',
  };
}

/** Fields to send to pg-api for a rent choice. */
export function rentPayload(choice: RentChoice) {
  return {
    occupancy: choice.occupancy,
    uses_geyser: choice.usesGeyser,
    rent_override: choice.customRent.trim() === '' ? null : Number(choice.customRent),
  };
}
