/** Dates as people in India see them. The server's own clock is UTC, 5 hours 30 minutes behind. */
export function indiaToday(at: Date = new Date()): string {
  return new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}
export function indiaMonth(at: Date = new Date()): string {
  return indiaToday(at).slice(0, 7);
}
