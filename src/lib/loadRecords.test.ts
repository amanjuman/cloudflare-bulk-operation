import { afterEach, describe, expect, it, vi } from "vitest";
import { loadRecords } from "./dns";

const creds = { kind: "token" as const, token: "tok" };
const zones = Array.from({ length: 10 }, (_, i) => ({ id: `z${i}`, name: `d${i}.com` }));
const page = (zoneId: string, n: number, total: number) =>
  Response.json({ success: true, errors: [], messages: [], result: Array.from({ length: n }, (_, i) => ({ id: `${zoneId}-${i}`, type: "A", name: "x", content: "192.0.2.1" })), result_info: { page: 1, per_page: 100, count: n, total_count: total } });

afterEach(() => vi.unstubAllGlobals());

describe("loadRecords", () => {
  it("loads several domains at a time and reports progress", async () => {
    let inFlight = 0;
    let peak = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      const z = /zones\/(\w+)\//.exec(String(input))![1]!;
      return page(z, 2, 2);
    }));
    const progress: number[] = [];
    const r = await loadRecords(zones, { credentials: creds, concurrency: 4, onProgress: (done) => progress.push(done) });
    expect(r.records).toHaveLength(20);
    expect(r.failed).toEqual([]);
    expect(peak).toBe(4);
    expect(progress.at(-1)).toBe(10);
    expect(r.records.map((x) => x.domain).slice(0, 2)).toEqual(["d0.com", "d0.com"]);
  });

  it("keeps going when a domain fails, and says which one and why", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const z = /zones\/(\w+)\//.exec(String(input))![1]!;
      if (z === "z3") return Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null }, { status: 403 });
      return page(z, 1, 1);
    }));
    const r = await loadRecords(zones, { credentials: creds, concurrency: 4 });
    expect(r.records).toHaveLength(9);
    expect(r.failed).toEqual([{ domain: "d3.com", message: "Authentication error" }]);
  });

  it("stops starting new domains when cancelled", async () => {
    const ac = new AbortController();
    const f = vi.fn(async (input: RequestInfo | URL) => {
      ac.abort();
      return page(/zones\/(\w+)\//.exec(String(input))![1]!, 1, 1);
    });
    vi.stubGlobal("fetch", f);
    const r = await loadRecords(zones, { credentials: creds, concurrency: 2, signal: ac.signal });
    expect(f.mock.calls.length).toBeLessThanOrEqual(2);
    expect(r.cancelled).toBe(true);
  });
});
