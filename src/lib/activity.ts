import { toCsv } from "./csv";
import { createStore } from "./store";

export type ActivityEntry = {
  id: number;
  time: string;
  method: string;
  path: string;
  status: number | null;
  ok: boolean;
  error?: string;
  ms: number;
};

const MAX = 5000;
let nextId = 1;

/** Every Cloudflare call made in this visit, newest first. Kept in the page only. */
export const activityStore = createStore<ActivityEntry[]>([]);

export function logActivity(e: Omit<ActivityEntry, "id">): void {
  const next = [{ ...e, id: nextId++ }, ...activityStore.get()];
  activityStore.set(next.length > MAX ? next.slice(0, MAX) : next);
}

export function clearActivity(): void {
  activityStore.set([]);
}

export function activityToCsv(entries: ActivityEntry[]): string {
  return toCsv(
    ["time", "method", "path", "status", "ok", "ms", "error"],
    entries.map((e) => [e.time, e.method, e.path, e.status === null ? "" : String(e.status), String(e.ok), String(e.ms), e.error ?? ""]),
  );
}
