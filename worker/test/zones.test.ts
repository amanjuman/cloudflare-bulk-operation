import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { makeEnv, req, SAME_ORIGIN } from "./helpers";

const OK = { success: true, errors: [], messages: [], result: [] };
const ACC = "0123456789abcdef0123456789abcdef";
const ZONE = "fedcba9876543210fedcba9876543210";
const CF = "https://api.cloudflare.com/client/v4";
const TOKEN = { Authorization: "Bearer tok" };

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function stubFetch() {
  const fn = vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) => jsonRes(OK));
  vi.stubGlobal("fetch", fn);
  return fn;
}

const call = (path: string, headers: Record<string, string> = TOKEN) =>
  app.fetch(req(path, { headers: { ...SAME_ORIGIN, ...headers } }), makeEnv());

afterEach(() => vi.unstubAllGlobals());

describe("read-only zone routes", () => {
  it.each([
    [`/api/zones?account=${ACC}`, `${CF}/zones?account.id=${ACC}&page=1&per_page=50`],
    [`/api/zones?account=${ACC}&page=2`, `${CF}/zones?account.id=${ACC}&page=2&per_page=50`],
    [`/api/zones/${ZONE}/dns_records`, `${CF}/zones/${ZONE}/dns_records?page=1&per_page=100`],
    [`/api/zones/${ZONE}/redirects`, `${CF}/zones/${ZONE}/rulesets/phases/http_request_dynamic_redirect/entrypoint`],
    [`/api/zones/${ZONE}/settings/ssl`, `${CF}/zones/${ZONE}/settings/ssl`],
  ])("%s makes exactly one GET to %s", async (path, upstream) => {
    const f = stubFetch();
    const res = await call(path);
    expect(res.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(f.mock.calls[0]![0])).toBe(upstream);
    expect(f.mock.calls[0]![1]?.method).toBe("GET");
  });

  it.each([
    "/api/zones",
    "/api/zones?account=xyz",
    `/api/zones?account=${ACC.toUpperCase()}`,
    `/api/zones?account=${ACC}&page=0`,
    "/api/zones/not-a-zone/dns_records",
    `/api/zones/${ZONE}/dns_records?page=abc`,
    "/api/zones/..%2Faccounts/redirects",
  ])("rejects %s with 400 and no upstream call", async (path) => {
    const f = stubFetch();
    const res = await call(path);
    expect(res.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it.each(["dns_records", "redirects", "settings/ssl"])("zones/<id>/%s requires credentials", async (sub) => {
    const f = stubFetch();
    const res = await call(`/api/zones/${ZONE}/${sub}`, {});
    expect(res.status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });

  it("does not offer other zone settings, and refuses an invalid record before calling Cloudflare", async () => {
    const f = stubFetch();
    expect((await call(`/api/zones/${ZONE}/settings/always_use_https`)).status).toBe(404);
    const post = await app.fetch(
      req(`/api/zones/${ZONE}/dns_records`, { method: "POST", headers: { ...SAME_ORIGIN, ...TOKEN }, body: "{}" }),
      makeEnv(),
    );
    expect(post.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });
});
