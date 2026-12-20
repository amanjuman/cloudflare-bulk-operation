import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { makeEnv, req, SAME_ORIGIN } from "./helpers";

const ACC = "0123456789abcdef0123456789abcdef";
const ZONE = "fedcba9876543210fedcba9876543210";
const CF = "https://api.cloudflare.com/client/v4";
const TOKEN = { Authorization: "Bearer tok" };

function stubFetch() {
  const fn = vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) => Response.json({ success: true, errors: [], messages: [], result: {} }));
  vi.stubGlobal("fetch", fn);
  return fn;
}
const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = TOKEN) =>
  app.fetch(
    req(path, {
      method,
      headers: { ...SAME_ORIGIN, ...headers, "Content-Type": "application/json" },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
    makeEnv(),
  );
const sent = (f: ReturnType<typeof stubFetch>) => {
  const [url, init] = f.mock.calls[0]!;
  return { url: String(url), method: init?.method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) };
};

afterEach(() => vi.unstubAllGlobals());

describe("POST /api/zones (add a domain)", () => {
  it("creates a full zone in the given account with a body built by the Worker", async () => {
    const f = stubFetch();
    const res = await send("POST", "/api/zones", { account: ACC, name: "example.com", extra: "ignored", type: "partial" });
    expect(res.status).toBe(200);
    expect(sent(f)).toEqual({ url: `${CF}/zones`, method: "POST", body: { name: "example.com", account: { id: ACC }, type: "full" } });
  });

  it.each([
    [{ account: "nope", name: "example.com" }],
    [{ account: ACC, name: "not a domain" }],
    [{ account: ACC, name: "Example.com" }],
    [{ account: ACC, name: "a".repeat(250) + ".com" }],
    [{ account: ACC }],
    ["not json"],
    [[1, 2]],
  ])("rejects %j with 400 and no upstream call", async (body) => {
    const f = stubFetch();
    expect((await send("POST", "/api/zones", body)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("requires credentials", async () => {
    const f = stubFetch();
    expect((await send("POST", "/api/zones", { account: ACC, name: "example.com" }, {})).status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("DNS scan routes", () => {
  it("triggers a scan with no body", async () => {
    const f = stubFetch();
    expect((await send("POST", `/api/zones/${ZONE}/dns_scan`)).status).toBe(200);
    expect(sent(f)).toEqual({ url: `${CF}/zones/${ZONE}/dns_records/scan/trigger`, method: "POST", body: undefined });
  });

  it("lists scanned records page by page", async () => {
    const f = stubFetch();
    await send("GET", `/api/zones/${ZONE}/dns_scan?page=2`);
    expect(sent(f)).toMatchObject({ url: `${CF}/zones/${ZONE}/dns_records/scan/review?page=2&per_page=100`, method: "GET" });
  });

  it("accepts scanned records, passing on only record fields", async () => {
    const f = stubFetch();
    const rec = { type: "A", name: "example.com", content: "192.0.2.1", ttl: 1, proxied: true, id: "x", meta: { a: 1 }, evil: "y" };
    expect((await send("POST", `/api/zones/${ZONE}/dns_scan/accept`, { accepts: [rec] })).status).toBe(200);
    expect(sent(f)).toEqual({
      url: `${CF}/zones/${ZONE}/dns_records/scan/review`,
      method: "POST",
      body: { accepts: [{ type: "A", name: "example.com", content: "192.0.2.1", ttl: 1, proxied: true }] },
    });
  });

  it.each([
    [{}],
    [{ accepts: [] }],
    [{ accepts: "x" }],
    [{ accepts: [{ type: "A" }] }],
    [{ accepts: Array.from({ length: 501 }, () => ({ type: "A", name: "a", content: "b" })) }],
  ])("rejects accept body %j with 400", async (body) => {
    const f = stubFetch();
    expect((await send("POST", `/api/zones/${ZONE}/dns_scan/accept`, body)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("rejects a malformed zone id", async () => {
    const f = stubFetch();
    expect((await send("POST", "/api/zones/bad/dns_scan")).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/zones/:zone (remove a domain)", () => {
  it("deletes exactly that zone", async () => {
    const f = stubFetch();
    expect((await send("DELETE", `/api/zones/${ZONE}`)).status).toBe(200);
    expect(sent(f)).toEqual({ url: `${CF}/zones/${ZONE}`, method: "DELETE", body: undefined });
  });

  it("refuses a malformed zone id or missing credentials", async () => {
    const f = stubFetch();
    expect((await send("DELETE", "/api/zones/bad")).status).toBe(400);
    expect((await send("DELETE", `/api/zones/${ZONE}`, undefined, {})).status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });

  it("offers no delete on the zone list", async () => {
    const f = stubFetch();
    expect((await send("DELETE", "/api/zones")).status).toBe(404);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("pause and development mode", () => {
  it("pauses or unpauses with a body built by the Worker", async () => {
    const f = stubFetch();
    expect((await send("PATCH", `/api/zones/${ZONE}`, { paused: true, name: "evil.com" })).status).toBe(200);
    expect(sent(f)).toEqual({ url: `${CF}/zones/${ZONE}`, method: "PATCH", body: { paused: true } });
  });

  it("turns development mode on or off", async () => {
    const f = stubFetch();
    expect((await send("PATCH", `/api/zones/${ZONE}/settings/development_mode`, { value: "on" })).status).toBe(200);
    expect(sent(f)).toEqual({ url: `${CF}/zones/${ZONE}/settings/development_mode`, method: "PATCH", body: { value: "on" } });
  });

  it.each([
    ["PATCH", `/api/zones/${ZONE}`, { paused: "yes" }],
    ["PATCH", `/api/zones/${ZONE}`, {}],
    ["PATCH", `/api/zones/${ZONE}/settings/development_mode`, { value: "maybe" }],
  ])("rejects %s %s %j", async (method, path, body) => {
    const f = stubFetch();
    expect((await send(method, path, body)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("SSL/TLS settings", () => {
  it.each([
    ["ssl", "off"], ["ssl", "flexible"], ["ssl", "full"], ["ssl", "strict"],
    ["always_use_https", "on"], ["automatic_https_rewrites", "off"], ["min_tls_version", "1.2"],
  ])("sets %s to %s", async (setting, value) => {
    const f = stubFetch();
    expect((await send("PATCH", `/api/zones/${ZONE}/settings/${setting}`, { value, extra: 1 })).status).toBe(200);
    expect(sent(f)).toEqual({ url: `${CF}/zones/${ZONE}/settings/${setting}`, method: "PATCH", body: { value } });
  });

  it.each([
    ["ssl", "strict_plus"], ["always_use_https", "yes"], ["min_tls_version", "1.4"], ["security_level", "off"], ["..%2Fdns_records", "on"],
  ])("rejects %s = %s", async (setting, value) => {
    const f = stubFetch();
    expect((await send("PATCH", `/api/zones/${ZONE}/settings/${setting}`, { value })).status).toBeGreaterThanOrEqual(400);
    expect(f).not.toHaveBeenCalled();
  });

  it.each(["ssl", "always_use_https", "automatic_https_rewrites", "min_tls_version"])("reads %s", async (setting) => {
    const f = stubFetch();
    expect((await send("GET", `/api/zones/${ZONE}/settings/${setting}`)).status).toBe(200);
    expect(sent(f).url).toBe(`${CF}/zones/${ZONE}/settings/${setting}`);
  });
});

describe("Cloudflare DMARC Management", () => {
  it("reads the zone's DMARC Management status", async () => {
    const f = stubFetch();
    expect((await send("GET", `/api/zones/${ZONE}/dmarc_management`)).status).toBe(200);
    expect(sent(f)).toEqual({ url: `${CF}/zones/${ZONE}/email/auth/dmarc-reports`, method: "GET", body: undefined });
  });

  it.each([true, false])("turns it %s, sending only `enabled`", async (enabled) => {
    const f = stubFetch();
    expect((await send("PATCH", `/api/zones/${ZONE}/dmarc_management`, { enabled, skip_wizard: true, extra: 1 })).status).toBe(200);
    expect(sent(f)).toEqual({ url: `${CF}/zones/${ZONE}/email/auth/dmarc-reports`, method: "PATCH", body: { enabled } });
  });

  it.each([[{ enabled: "yes" }], [{}], ["nope"]])("rejects %j", async (body) => {
    const f = stubFetch();
    expect((await send("PATCH", `/api/zones/${ZONE}/dmarc_management`, body)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("Email Sending onboarding", () => {
  const SUB = "3f1c2a90-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
  const base = `${CF}/zones/${ZONE}/email/sending/subdomains`;

  it("lists sending domains", async () => {
    const f = stubFetch();
    expect((await send("GET", `/api/zones/${ZONE}/email_sending`)).status).toBe(200);
    expect(sent(f)).toEqual({ url: base, method: "GET", body: undefined });
  });

  it.each([["preview", `${base}/preview`], ["", base]])("passes only the domain name to %s", async (path, url) => {
    const f = stubFetch();
    const r = await send("POST", `/api/zones/${ZONE}/email_sending${path ? `/${path}` : ""}`, { name: "Example.COM", extra: 1 });
    expect(r.status).toBe(200);
    expect(sent(f)).toEqual({ url, method: "POST", body: { name: "example.com" } });
  });

  it.each([[{ name: "not a domain" }], [{}], ["x"]])("rejects %j", async (body) => {
    const f = stubFetch();
    expect((await send("POST", `/api/zones/${ZONE}/email_sending`, body)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("reads DNS status, fixes DNS with no body, and turns sending off", async () => {
    let f = stubFetch();
    await send("GET", `/api/zones/${ZONE}/email_sending/${SUB}/dns_status`);
    expect(sent(f)).toEqual({ url: `${base}/${SUB}/dns/status`, method: "GET", body: undefined });
    f = stubFetch();
    await send("POST", `/api/zones/${ZONE}/email_sending/${SUB}/dns`, { anything: 1 });
    expect(sent(f)).toEqual({ url: `${base}/${SUB}/dns`, method: "POST", body: undefined });
    f = stubFetch();
    await send("DELETE", `/api/zones/${ZONE}/email_sending/${SUB}`);
    expect(sent(f)).toEqual({ url: `${base}/${SUB}`, method: "DELETE", body: undefined });
  });

  it("refuses a sending domain id that is not a UUID", async () => {
    const f = stubFetch();
    expect((await send("DELETE", `/api/zones/${ZONE}/email_sending/..%2F..%2Fdns_records`)).status).toBe(400);
    expect((await send("GET", `/api/zones/${ZONE}/email_sending/abc/dns_status`)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });
});
