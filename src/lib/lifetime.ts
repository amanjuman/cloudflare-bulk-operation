/** How long a token should live; the app signs out at that time and says what to set on Cloudflare. */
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

/**
 * Cloudflare sets a token's expiry by date, so the date to enter is the day after the time runs
 * out: the token never stops working before the app has signed out.
 */
export function cloudflareEndDate(l: Lifetime, now = Date.now()): Date | undefined {
  const end = signOutAt(l, now);
  if (end === undefined) return undefined;
  const d = new Date(end);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
}

export function timeLeft(at: number, now = Date.now()): string {
  const left = at - now;
  if (left < 60_000) return "less than a minute";
  if (left < HOUR) return `${Math.floor(left / 60_000)} min`;
  if (left < DAY) return `${Math.floor(left / HOUR)} h`;
  const days = Math.floor(left / DAY);
  return `${days} day${days === 1 ? "" : "s"}`;
}
