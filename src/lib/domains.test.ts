import { afterEach, describe, expect, it, vi } from "vitest";
import { listAllDomains, statusGroup } from "./domains";

const A1 = { id: "0123456789abcdef0123456789abcdef", name: "Main", type: "standard" };
const A2 = { id: "fedcba9876543210fedcba9876543210", name: "Client", type: "standard" };
const creds = { kind: "token" as const, token: "tok" };

const zone = (i: number, acc = A1, extra: Record<string, unknown> = {}) => ({
  id: `z${i}`,
  name: `d${i}.com`,
  status: "active",
  plan: { name: "Free Website" },
  name_servers: ["kim.ns.cloudflare.com", "rita.ns.cloudflare.com"],
  account: { id: acc.id, name: acc.name },
  created_on: "2026-03-06T10:00:00.123Z",
  ...extra,
});
const page = (result: unknown[], total: number, p: number) =>
  Response.json({ success: true, errors: [], messages: [], result, result_info: { page: p, per_page: 50, count: result.length, total_count: total } });

afterEach(() => vi.unstubAllGlobals());

describe("listAllDomains", () => {
  it("loads every page of every account and flattens zones into rows", async () => {
    const f = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), "https://x");
      const p = Number(u.searchParams.get("page"));
      if (u.searchParams.get("account") === A1.id) {
        return p === 1 ? page(Array.from({ length: 50 }, (_, i) => zone(i)), 51, 1) : page([zone(50)], 51, 2);
      }
      return page([zone(99, A2, { status: "pending", name_servers: ["a.ns", "b.ns", "c.ns"] })], 1, 1);
    });
    vi.stubGlobal("fetch", f);
    const rows = await listAllDomains([A1, A2], creds);
    expect(f).toHaveBeenCalledTimes(3);
    expect(rows).toHaveLength(52);
    expect(rows[0]).toEqual({
      id: "z0",
      name: "d0.com",
      status: "active",
      plan: "Free Website",
      ns1: "kim.ns.cloudflare.com",
      ns2: "rita.ns.cloudflare.com",
      nameservers: ["kim.ns.cloudflare.com", "rita.ns.cloudflare.com"],
      accountId: A1.id,
      account: "Main",
      added: "2026-03-06",
      paused: false,
      devMode: "off",
      modified: "",
    });
    expect(rows[51]).toMatchObject({ name: "d99.com", status: "pending", account: "Client", nameservers: ["a.ns", "b.ns", "c.ns"] });
  });

  it("copes with missing optional fields", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => page([{ id: "z", name: "x.com", status: "initializing" }], 1, 1)));
    expect((await listAllDomains([A1], creds))[0]).toMatchObject({ plan: "", ns1: "", ns2: "", account: "Main", added: "" });
  });
});

describe("statusGroup", () => {
  it("groups Cloudflare statuses into active, pending and other", () => {
    expect(["active", "pending", "initializing", "moved", "deleted", "read only"].map(statusGroup)).toEqual([
      "active", "pending", "other", "other", "other", "other",
    ]);
  });
});
