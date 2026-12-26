/**
 * Room types and what they cost. Each PG makes its own list in Settings, so nothing here
 * knows about "Single" or "Double". Used by the server and by the owner's screens.
 */
export type Occupancy = "bed" | "whole_room";

export interface RoomType {
  name: string;
  beds: number;
  /** Monthly rent for one bed. In a one-bed room that is the room's rent. */
  bedRent: number;
  /** Monthly rent when one tenant takes the whole room. Null: not offered. */
  wholeRent: number | null;
}

export const MAX_BEDS = 30;

function money(v: unknown): number | null {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? n : null;
}

/** Checks a list of room types. Throws an Error whose message can be shown to the owner. */
export function parseRoomTypes(raw: unknown): RoomType[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("Add at least one room type.");
  if (raw.length > 20) throw new Error("You can have up to 20 room types.");
  const seen = new Set<string>();
  return raw.map((r: any) => {
    const name = String(r?.name ?? "").trim();
    if (!name || name.length > 40) throw new Error("Give each room type a name of up to 40 letters.");
    if (seen.has(name.toLowerCase())) throw new Error(`${name} is listed twice.`);
    seen.add(name.toLowerCase());
    const beds = Number(r?.beds);
    if (!Number.isInteger(beds) || beds < 1 || beds > MAX_BEDS) {
      throw new Error(`Enter how many beds a ${name} room has, from 1 to ${MAX_BEDS}.`);
    }
    const bedRent = money(r?.bedRent);
    if (bedRent === null) throw new Error(`Enter the monthly rent for ${name}.`);
    const blankWhole = r?.wholeRent === null || r?.wholeRent === undefined || r?.wholeRent === "";
    const wholeRent = beds === 1 || blankWhole ? null : money(r.wholeRent);
    if (beds > 1 && !blankWhole && wholeRent === null) throw new Error(`Check the whole-room rent for ${name}.`);
    return { name, beds, bedRent, wholeRent };
  });
}

export function findRoomType(types: RoomType[] | null | undefined, name: unknown): RoomType | null {
  const key = String(name ?? "").trim().toLowerCase();
  return (types || []).find((t) => t.name.toLowerCase() === key) || null;
}

export function canTakeWhole(type: RoomType | null | undefined): boolean {
  return !!type && type.beds > 1 && type.wholeRent !== null;
}

export function baseRentFor(type: RoomType | null, occupancy: Occupancy): number | null {
  if (!type) return null;
  if (occupancy === "whole_room" && canTakeWhole(type)) return type.wholeRent;
  return type.bedRent;
}

/** 2 before 10, and A-2 before A-10. */
export function compareRoomNumbers(a: unknown, b: unknown): number {
  return String(a ?? "").localeCompare(String(b ?? ""), "en", { numeric: true, sensitivity: "base" });
}
