/** How long the app keeps the credentials before signing out by itself. */
export type Lifetime = "1h" | "1d" | "7d" | "30d" | "none";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const LIFETIMES: { id: Lifetime; label: string; ms?: number }[] = [
  { id: "1h", label: "1 hour", ms: HOUR },
  { id: "1d", label: "1 day", ms: DAY },
  { id: "7d", label: "7 days", ms: 7 * DAY },
  { id: "30d", label: "30 days", ms: 30 * DAY },
  { id: "none", label: "Never (until I disconnect)" },
];
const ms = (l: Lifetime) => LIFETIMES.find((x) => x.id === l)?.ms;

export const signOutAt = (l: Lifetime, now = Date.now()): number | undefined => {
  const d = ms(l);
  return d === undefined ? undefined : now + d;
};

export function timeLeft(at: number, now = Date.now()): string {
  const left = at - now;
  if (left < 60_000) return "less than a minute";
  if (left < HOUR) return `${Math.floor(left / 60_000)} min`;
  if (left < DAY) return `${Math.floor(left / HOUR)} h`;
  const days = Math.floor(left / DAY);
  return `${days} day${days === 1 ? "" : "s"}`;
}
