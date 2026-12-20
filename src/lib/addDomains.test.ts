import { afterEach, describe, expect, it, vi } from "vitest";
import { addDomain, importDns, nameserverGroups, parseDomainList, usualPair } from "./addDomains";

const ACC = "0123456789abcdef0123456789abcdef";
const ZONE = "fedcba9876543210fedcba9876543210";
const creds = { kind: "token" as const, token: "tok" };
const ok = (result: unknown, info?: unknown) => Response.json({ success: true, errors: [], messages: [], result, result_info: info });
const fail = (status: number, code: number, message: string) =>
  Response.json({ success: false, errors: [{ code, message }], messages: [], result: null }, { status });
const noSleep = async () => {};

afterEach(() => vi.unstubAllGlobals());

describe("parseDomainList", () => {
  it("splits on lines, commas and spaces, tidies each name and removes duplicates", () => {
    const r = parseDomainList("Example.com, https://www.Foo.net/path?x=1\nbar.org  example.com\n\nhttp://baz.io:8080/\nqux.dev.", new Set());
    expect(r.entries.map((e) => e.name)).toEqual(["example.com", "foo.net", "bar.org", "baz.io", "qux.dev"]);
    expect(r.duplicates).toBe(1);
    expect(r.invalid).toEqual([]);
  });

  it("flags invalid names with their line number", () => {
    const r = parseDomainList("good.com\nnot_a_domain\n-bad-.com\nlocalhost", new Set());
    expect(r.entries.map((e) => e.name)).toEqual(["good.com"]);
    expect(r.invalid).toEqual([
      { line: 2, text: "not_a_domain" },
      { line: 3, text: "-bad-.com" },
      { line: 4, text: "localhost" },
    ]);
  });

  it("converts international names to the form Cloudflare expects", () => {
    expect(parseDomainList("bücher.de", new Set()).entries[0]!.name).toBe("xn--bcher-kva.de");
  });

  it("warns about names that look like subdomains, but not common two-part endings", () => {
    const r = parseDomainList("shop.example.com\nexample.co.uk", new Set());
    expect(r.entries[0]).toMatchObject({ name: "shop.example.com", warning: expect.stringMatching(/subdomain/i) });
    expect(r.entries[1]!.warning).toBeUndefined();
  });

  it("marks names already in the loaded domain list", () => {
    const r = parseDomainList("have.com\nnew.com", new Set(["have.com"]));
    expect(r.entries).toEqual([{ name: "have.com", exists: true }, { name: "new.com" }]);
  });
});

describe("addDomain", () => {
  it("creates the zone and returns its nameservers", async () => {
    const f = vi.fn(async () => ok({ id: ZONE, name: "a.com", status: "pending", name_servers: ["kim.ns", "rita.ns"] }));
    vi.stubGlobal("fetch", f);
    expect(await addDomain(ACC, "a.com", creds, noSleep)).toEqual({ result: "added", zoneId: ZONE, nameservers: ["kim.ns", "rita.ns"] });
    const [url, init] = f.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("/api/zones");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ account: ACC, name: "a.com" });
  });

  it("reports a domain that already exists", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => fail(400, 1061, "example.com already exists")));
    expect(await addDomain(ACC, "example.com", creds, noSleep)).toEqual({ result: "exists", error: "example.com already exists" });
  });

  it("reports other refusals with Cloudflare's message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => fail(400, 1049, "not a registered domain")));
    expect(await addDomain(ACC, "x.com", creds, noSleep)).toEqual({ result: "failed", error: "not a registered domain" });
  });

  it("waits and retries when rate limited", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(fail(429, 10000, "Rate limited"))
      .mockResolvedValueOnce(ok({ id: ZONE, name_servers: ["a", "b"] }));
    vi.stubGlobal("fetch", f);
    const sleep = vi.fn(noSleep);
    expect((await addDomain(ACC, "a.com", creds, sleep)).result).toBe("added");
    expect(sleep).toHaveBeenCalledWith(10_000);
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe("importDns", () => {
  const rec = (i: number) => ({ id: `r${i}`, type: "A", name: "a.com", content: `192.0.2.${i}`, ttl: 1, proxied: false });

  it("triggers a scan, waits until two looks agree, then accepts every record found", async () => {
    const lists = [[rec(1)], [rec(1), rec(2)], [rec(1), rec(2)]];
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      calls.push(`${init?.method} ${path}`);
      if (path.endsWith("/dns_scan") && init?.method === "POST") return ok(null);
      if (path.includes("/dns_scan?")) { const l = lists.shift()!; return ok(l, { page: 1, per_page: 100, count: l.length, total_count: l.length }); }
      return ok({ accepts: JSON.parse(String(init?.body)).accepts });
    }));
    expect(await importDns(ZONE, creds, noSleep)).toEqual({ imported: 2 });
    expect(calls).toEqual([
      `POST /api/zones/${ZONE}/dns_scan`,
      `GET /api/zones/${ZONE}/dns_scan?page=1`,
      `GET /api/zones/${ZONE}/dns_scan?page=1`,
      `GET /api/zones/${ZONE}/dns_scan?page=1`,
      `POST /api/zones/${ZONE}/dns_scan/accept`,
    ]);
  });

  it("imports nothing when the scan finds nothing", async () => {
    const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "POST" ? ok(null) : ok([], { page: 1, per_page: 100, count: 0, total_count: 0 }),
    );
    vi.stubGlobal("fetch", f);
    expect(await importDns(ZONE, creds, noSleep)).toEqual({ imported: 0 });
    expect(f.mock.calls.filter(([p]) => String(p).endsWith("/accept"))).toHaveLength(0);
  });
});

describe("nameserver pairs", () => {
  const d = (accountId: string, ns: string[]) => ({ accountId, nameservers: ns });
  it("finds the pair most of an account's domains use, ignoring order and case", () => {
    expect(usualPair([d("a", ["Kim.ns.cloudflare.com", "rita.ns.cloudflare.com"]), d("a", ["rita.ns.cloudflare.com", "kim.ns.cloudflare.com"]), d("a", ["x.ns.cloudflare.com", "y.ns.cloudflare.com"]), d("b", ["p.ns", "q.ns"]), d("b", ["p.ns", "q.ns"])], "a"))
      .toEqual({ pair: ["kim.ns.cloudflare.com", "rita.ns.cloudflare.com"], count: 2, of: 3 });
    expect(usualPair([], "a")).toBeNull();
  });

  it("groups added domains by pair, the usual or largest group first", () => {
    const rows = [
      { name: "one.com", nameservers: ["kim.ns.cloudflare.com", "rita.ns.cloudflare.com"] },
      { name: "odd.com", nameservers: ["x.ns.cloudflare.com", "y.ns.cloudflare.com"] },
      { name: "two.com", nameservers: ["rita.ns.cloudflare.com", "kim.ns.cloudflare.com"] },
    ];
    expect(nameserverGroups(rows, ["x.ns.cloudflare.com", "y.ns.cloudflare.com"])).toEqual([
      { pair: ["x.ns.cloudflare.com", "y.ns.cloudflare.com"], domains: ["odd.com"], usual: true },
      { pair: ["kim.ns.cloudflare.com", "rita.ns.cloudflare.com"], domains: ["one.com", "two.com"], usual: false },
    ]);
    expect(nameserverGroups(rows)[0]).toMatchObject({ domains: ["one.com", "two.com"], usual: true });
  });
});
