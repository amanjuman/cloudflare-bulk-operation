import { beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import { checkAccountPermissions, needsAttention, USED_FOR } from "./permissionCheck";
import { resetUsage, callsInWindow } from "./usage";
import { clearActivity } from "./activity";

const ACC = { id: "0123456789abcdef0123456789abcdef", name: "Main", type: "standard" };
const ZONE = "fedcba9876543210fedcba9876543210";
const creds = { kind: "token" as const, token: "tok" };
const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ok = (result: unknown) => jsonRes({ success: true, errors: [], messages: [], result });
const fail = (status: number, code: number, message: string) =>
  jsonRes({ success: false, errors: [{ code, message }], messages: [], result: null }, status);

function route(map: Record<string, () => Response>) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    const key = Object.keys(map).find((k) => path.startsWith(k));
    if (!key) throw new Error("unexpected call " + path);
    return map[key]!();
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const byName = (r: Awaited<ReturnType<typeof checkAccountPermissions>>) =>
  Object.fromEntries(r.results.map((x) => [x.permission, x.status]));

beforeEach(() => {
  resetUsage();
  clearActivity();
});
afterEach(() => vi.unstubAllGlobals());

describe("checkAccountPermissions", () => {
  it("checks Email Sending as optional: without it nothing needs attention", async () => {
    route({
      "/api/zones?": () => ok([{ id: ZONE, name: "example.com" }]),
      [`/api/zones/${ZONE}/dns_records`]: () => ok([]),
      [`/api/zones/${ZONE}/redirects`]: () => ok({ rules: [] }),
      [`/api/zones/${ZONE}/settings/ssl`]: () => ok({ value: "full" }),
      [`/api/zones/${ZONE}/email_sending`]: () => fail(403, 10000, "Authentication error"),
    });
    const r = await checkAccountPermissions(ACC, creds);
    expect(r.results.find((x) => x.permission === "Email Sending: Edit")).toMatchObject({ status: "missing", optional: true });
    expect(needsAttention([r])).toBe(false);
    expect(USED_FOR["Email Sending: Edit"]).toMatch(/Email Sending/);
  });

  it("marks everything found when every read-only check passes", async () => {
    const f = route({
      "/api/zones?": () => ok([{ id: ZONE, name: "example.com" }]),
      [`/api/zones/${ZONE}/dns_records`]: () => ok([]),
      [`/api/zones/${ZONE}/redirects`]: () => ok({ rules: [] }),
      [`/api/zones/${ZONE}/settings/ssl`]: () => ok({ value: "full" }),
      [`/api/zones/${ZONE}/email_sending`]: () => ok([]),
    });
    const r = await checkAccountPermissions(ACC, creds);
    expect(byName(r)).toEqual({
      "Account Settings: Read": "ok",
      "Zone: Edit": "ok",
      "DNS: Edit": "ok",
      "Single Redirect: Edit": "ok",
      "Zone Settings: Edit": "ok",
      "Email Sending: Edit": "ok",
    });
    expect(String(f.mock.calls[0]![0])).toBe(`/api/zones?account=${ACC.id}&page=1`);
    expect(f).toHaveBeenCalledTimes(5);
    expect(callsInWindow()).toBe(5);
    expect(needsAttention([r])).toBe(false);
  });

  it("treats a missing redirect ruleset (404) as access granted", async () => {
    route({
      "/api/zones?": () => ok([{ id: ZONE, name: "example.com" }]),
      [`/api/zones/${ZONE}/dns_records`]: () => ok([]),
      [`/api/zones/${ZONE}/redirects`]: () => fail(404, 10003, "Could not find entrypoint ruleset"),
      [`/api/zones/${ZONE}/settings/ssl`]: () => ok({ value: "full" }),
    });
    expect(byName(await checkAccountPermissions(ACC, creds))["Single Redirect: Edit"]).toBe("ok");
  });

  it("marks a permission missing when Cloudflare answers with an authentication error", async () => {
    route({
      "/api/zones?": () => ok([{ id: ZONE, name: "example.com" }]),
      [`/api/zones/${ZONE}/dns_records`]: () => fail(403, 10000, "Authentication error"),
      [`/api/zones/${ZONE}/redirects`]: () => fail(403, 10000, "Authentication error"),
      [`/api/zones/${ZONE}/settings/ssl`]: () => fail(403, 9109, "Unauthorized to access requested resource"),
    });
    const r = await checkAccountPermissions(ACC, creds);
    expect(byName(r)).toMatchObject({ "Zone: Edit": "ok", "DNS: Edit": "missing", "Single Redirect: Edit": "missing", "Zone Settings: Edit": "missing" });
    expect(needsAttention([r])).toBe(true);
  });

  it("cannot check zone-level permissions when no domain is visible, and says why", async () => {
    const f = route({ "/api/zones?": () => ok([]) });
    const r = await checkAccountPermissions(ACC, creds);
    expect(byName(r)).toMatchObject({ "Zone: Edit": "unchecked", "DNS: Edit": "unchecked", "Single Redirect: Edit": "unchecked", "Zone Settings: Edit": "unchecked" });
    expect(r.results.find((x) => x.permission === "Zone: Edit")!.detail).toMatch(/no domains/i);
    expect(f).toHaveBeenCalledTimes(1);
    expect(needsAttention([r])).toBe(false);
  });

  it("stops after the zone list when Zone access is refused", async () => {
    const f = route({ "/api/zones?": () => fail(403, 9109, "Unauthorized to access requested resource") });
    const r = await checkAccountPermissions(ACC, creds);
    expect(byName(r)).toMatchObject({ "Zone: Edit": "missing", "DNS: Edit": "unchecked" });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("reports other failures as errors with Cloudflare's message, not as missing", async () => {
    route({
      "/api/zones?": () => ok([{ id: ZONE, name: "example.com" }]),
      [`/api/zones/${ZONE}/dns_records`]: () => fail(500, 1000, "Internal error"),
      [`/api/zones/${ZONE}/redirects`]: () => ok({ rules: [] }),
      [`/api/zones/${ZONE}/settings/ssl`]: () => ok({ value: "full" }),
    });
    const r = await checkAccountPermissions(ACC, creds);
    const dns = r.results.find((x) => x.permission === "DNS: Edit")!;
    expect(dns.status).toBe("error");
    expect(dns.detail).toContain("Internal error");
    expect(needsAttention([r])).toBe(true);
  });
});

describe("USED_FOR", () => {
  it("says which features need each permission", () => {
    expect(USED_FOR["Zone Settings: Edit"]).toMatch(/SSL\/TLS/);
    expect(USED_FOR["DNS: Edit"]).toMatch(/DMARC/);
    expect(USED_FOR["Single Redirect: Edit"]).toMatch(/Redirects/);
    expect(USED_FOR["Zone: Edit"]).toMatch(/domains/i);
  });
});
