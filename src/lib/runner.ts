import { ApiError } from "./api";

export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Temporary trouble worth another try: rate limits, server errors, the network. */
function retryable(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 429 || err.status === 0 || err.status >= 500);
}

/** Up to 3 retries, waiting 10 s after a rate limit and 3 s after other temporary errors. */
/**
 * "all" retries rate limits, network errors and 5xx. "rateLimit" retries only 429: for creates, where a
 * timeout or 5xx may come after Cloudflare already made the change and a repeat would duplicate it.
 */
export type RetryMode = "all" | "rateLimit";

export async function withRetry<T>(fn: () => Promise<T>, sleep: Sleep = realSleep, mode: RetryMode = "all"): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const ok = mode === "all" ? retryable(err) : err instanceof ApiError && err.status === 429;
      if (!ok || attempt >= 3) throw err;
      await sleep((err as ApiError).status === 429 ? 10_000 : 3_000);
    }
  }
}

export type Task<R = unknown> = { id: string; label: string; group?: string; retry?: RetryMode; run: () => Promise<R> };
export type TaskState<R = unknown> = {
  id: string;
  label: string;
  group?: string;
  status: "waiting" | "running" | "done" | "failed" | "stopped";
  result?: R;
  error?: string;
};
export type RunState<R = unknown> = { tasks: TaskState<R>[]; running: boolean; paused: boolean };

/**
 * Runs tasks one at a time (Cloudflare's limit is 1,200 calls per 5 minutes), each through
 * withRetry. Pause waits between tasks; Stop marks the rest stopped; failures can be retried.
 */
export function createRunner<R>(tasks: Task<R>[], onChange: (s: RunState<R>) => void, sleep: Sleep = realSleep) {
  const states: TaskState<R>[] = tasks.map(({ id, label, group }) => ({ id, label, group, status: "waiting" }));
  let running = false;
  let paused = false;
  let stopped = false;
  let wake: (() => void) | null = null;
  const snapshot = (): RunState<R> => ({ tasks: states.map((s) => ({ ...s })), running, paused });
  const emit = () => onChange(snapshot());

  async function runIndexes(indexes: number[]) {
    running = true;
    stopped = false;
    emit();
    for (const i of indexes) {
      while (paused && !stopped) await new Promise<void>((r) => (wake = r));
      if (stopped) {
        states[i] = { ...states[i]!, status: "stopped" };
        continue;
      }
      states[i] = { ...states[i]!, status: "running", error: undefined };
      emit();
      try {
        const result = await withRetry(tasks[i]!.run, sleep, tasks[i]!.retry);
        states[i] = { ...states[i]!, status: "done", result };
      } catch (err) {
        states[i] = { ...states[i]!, status: "failed", error: err instanceof ApiError ? err.cloudflareMessage : String(err) };
      }
      emit();
    }
    running = false;
    paused = false;
    emit();
  }

  return {
    state: snapshot,
    start: () => runIndexes(tasks.map((_, i) => i)),
    retryFailed: () => runIndexes(states.flatMap((s, i) => (s.status === "failed" || s.status === "stopped" ? [i] : []))),
    pause() {
      paused = true;
      emit();
    },
    resume() {
      paused = false;
      wake?.();
      wake = null;
      emit();
    },
    stop() {
      stopped = true;
      paused = false;
      wake?.();
      wake = null;
    },
  };
}

/** Calls fn for every item, at most n at a time. */
export async function mapPool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
}
