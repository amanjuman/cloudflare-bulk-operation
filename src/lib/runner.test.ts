import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { createRunner, mapPool, withRetry } from "./runner";

const noSleep = async () => {};

describe("withRetry", () => {
  it("retries rate limits, Cloudflare server errors and network failures, but not refusals", async () => {
    const sleep = vi.fn(noSleep);
    for (const err of [new ApiError(429, 971, "slow down"), new ApiError(502, "upstream_unreachable", "x"), new ApiError(0, "network", "x")]) {
      const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce("ok");
      expect(await withRetry(fn, sleep)).toBe("ok");
    }
    const refuse = vi.fn().mockRejectedValue(new ApiError(400, 81057, "bad"));
    await expect(withRetry(refuse, sleep)).rejects.toThrow("bad");
    expect(refuse).toHaveBeenCalledTimes(1);
  });

  it("gives up after 3 retries", async () => {
    const fn = vi.fn().mockRejectedValue(new ApiError(429, 971, "slow"));
    await expect(withRetry(fn, noSleep)).rejects.toThrow("slow");
    expect(fn).toHaveBeenCalledTimes(4);
  });
});

describe("createRunner", () => {
  it("runs tasks in order, records results and failures, and can retry the failures", async () => {
    let failB = true;
    const states: string[][] = [];
    const r = createRunner(
      [
        { id: "a", label: "A", run: async () => "did a" },
        { id: "b", label: "B", run: async () => { if (failB) throw new ApiError(400, 1, "nope"); return "did b"; } },
      ],
      (s) => states.push(s.tasks.map((t) => t.status)),
      noSleep,
    );
    await r.start();
    expect(r.state().tasks.map((t) => [t.status, t.result ?? t.error])).toEqual([["done", "did a"], ["failed", "nope"]]);
    failB = false;
    await r.retryFailed();
    expect(r.state().tasks.map((t) => t.status)).toEqual(["done", "done"]);
    expect(states.length).toBeGreaterThan(2);
  });

  it("stops: the rest are marked stopped", async () => {
    const r = createRunner(
      [
        { id: "a", label: "A", run: async () => { r.stop(); return 1; } },
        { id: "b", label: "B", run: async () => 2 },
      ],
      () => {},
      noSleep,
    );
    await r.start();
    expect(r.state().tasks.map((t) => t.status)).toEqual(["done", "stopped"]);
  });

  it("pauses between tasks and resumes", async () => {
    let release!: () => void;
    const r = createRunner(
      [
        { id: "a", label: "A", run: async () => { r.pause(); return 1; } },
        { id: "b", label: "B", run: async () => 2 },
      ],
      () => {},
      noSleep,
    );
    const done = r.start();
    await new Promise((res) => setTimeout(res, 10));
    expect(r.state().paused).toBe(true);
    expect(r.state().tasks[1]!.status).toBe("waiting");
    release = () => r.resume();
    release();
    await done;
    expect(r.state().tasks[1]!.status).toBe("done");
  });
});

describe("retry modes", () => {
  it("in rateLimit mode, retries a 429 but not a 5xx or network error, so creates are not sent twice", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const fail502 = vi.fn().mockRejectedValue(new ApiError(502, "upstream_unreachable", "x"));
    await expect(withRetry(fail502, sleep, "rateLimit")).rejects.toThrow();
    expect(fail502).toHaveBeenCalledTimes(1);
    const fail429 = vi.fn().mockRejectedValueOnce(new ApiError(429, 971, "slow")).mockResolvedValue("ok");
    expect(await withRetry(fail429, sleep, "rateLimit")).toBe("ok");
  });

  it("the runner honours a task's retry mode", async () => {
    const run = vi.fn().mockRejectedValue(new ApiError(504, "timeout", "x"));
    const runner = createRunner([{ id: "1", label: "create", retry: "rateLimit", run }], () => {}, async () => {});
    await runner.start();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("mapPool", () => {
  it("runs at most n at a time and visits every item", async () => {
    let now = 0;
    let peak = 0;
    const seen: number[] = [];
    await mapPool([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
      peak = Math.max(peak, ++now);
      await new Promise((r) => setTimeout(r, 2));
      seen.push(x);
      now--;
    });
    expect(peak).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
