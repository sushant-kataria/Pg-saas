/** " · Floor 2", " · Terrace", or nothing when the PG has not set a floor. */
export function floorLabel(floor: unknown): string {
  const text = String(floor ?? '').trim();
  if (!text) return '';
  return /^\d+$/.test(text) ? ` · Floor ${text}` : ` · ${text}`;
}

export const MAX_ROOMS_AT_ONCE = 200;

/**
 * Turns what an owner types into room numbers. Commas or new lines separate rooms, and
 * "101 to 110" or "A-1 to A-6" fills in the ones between. A hyphen is part of the name.
 * Throws an Error whose message can be shown.
 */
export function parseRoomNumbers(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (n: string) => {
    if (n.length > 20) throw new Error(`"${n.slice(0, 20)}…" is too long. Use up to 20 letters for a room.`);
    const key = n.toLowerCase();
    if (seen.has(key)) throw new Error(`Room ${n} is typed twice.`);
    seen.add(key);
    out.push(n);
    if (out.length > MAX_ROOMS_AT_ONCE) throw new Error(`Add up to ${MAX_ROOMS_AT_ONCE} rooms at a time.`);
  };
  for (const part of text.split(/[,\n]/).map((p) => p.trim().replace(/\s+/g, ' ')).filter(Boolean)) {
    const range = part.match(/^(.*?)(\d+) to (.*?)(\d+)$/i);
    if (!range) {
      add(part);
      continue;
    }
    const [, prefix, from, prefix2, to] = range;
    const start = Number(from), end = Number(to);
    if ((prefix2 && prefix2.toLowerCase() !== prefix.toLowerCase()) || end < start) {
      throw new Error(`Check "${part}". Write it like 101 to 110.`);
    }
    if (end - start >= MAX_ROOMS_AT_ONCE) throw new Error(`Add up to ${MAX_ROOMS_AT_ONCE} rooms at a time.`);
    for (let i = start; i <= end; i++) add(prefix + String(i).padStart(from.length, '0'));
  }
  return out;
}
