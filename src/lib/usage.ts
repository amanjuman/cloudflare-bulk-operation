import { createStore } from "./store";

/** Cloudflare's API limit: 1,200 calls per 5 minutes per user. */
export const USAGE_LIMIT = 1200;
const WINDOW_MS = 5 * 60 * 1000;

let calls: number[] = [];
export const usageStore = createStore(0);

function prune(now: number) {
  while (calls.length > 0 && calls[0]! <= now - WINDOW_MS) calls.shift();
}

export function callsInWindow(now = Date.now()): number {
  prune(now);
  return calls.length;
}

export function recordCall(now = Date.now()): void {
  calls.push(now);
  usageStore.set(callsInWindow(now));
}

/** Refreshes the published count so old calls drop out while idle. Returns a stop function. */
export function startUsageTicker(): () => void {
  const id = setInterval(() => usageStore.set(callsInWindow()), 5000);
  return () => clearInterval(id);
}

export function resetUsage(): void {
  calls = [];
  usageStore.set(0);
}
