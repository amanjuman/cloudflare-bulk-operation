import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { makeEnv, req, SAME_ORIGIN } from "./helpers";

const ZONE = "fedcba9876543210fedcba9876543210";
const REC = "0123456789abcdef0123456789abcdef";
const CF = "https://api.cloudflare.com/client/v4";
const TOKEN = { Authorization: "Bearer tok" };

function stubFetch() {
  const fn = vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) => Response.json({ success: true, errors: [], messages: [], result: {} }));
  vi.stubGlobal("fetch", fn);
  return fn;
}
const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = TOKEN) =>
  app.fetch(req(path, { method, headers: { ...SAME_ORIGIN, ...headers, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), makeEnv());
const sent = (f: ReturnType<typeof stubFetch>) => {
  const [url, init] = f.mock.calls[0]!;
  return { url: String(url), method: init?.method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) };
};

afterEach(() => vi.unstubAllGlobals());

describe("DNS record writes", () => {
  it("creates a record with only record fields", async () => {
    const f = stubFetch();
    const res = await send("POST", `/api/zones/${ZONE}/dns_records`, { type: "A", name: "a.com", content: "192.0.2.1", ttl: 1, proxied: true, zone_id: "x", id: "y" });
    expect(res.status).toBe(200);
    expect(sent(f)).toEqual({ url: `${CF}/zones/${ZONE}/dns_records`, method: "POST", body: { type: "A", name: "a.com", content: "192.0.2.1", ttl: 1, proxied: true } });
  });

  it("creates SRV and CAA records from data", async () => {
    const f = stubFetch();
    await send("POST", `/api/zones/${ZONE}/dns_records`, { type: "SRV", name: "_sip._tcp.a.com", ttl: 1, data: { priority: 10, weight: 5, port: 5060, target: "sip.a.com" } });
    expect(sent(f).body).toEqual({ type: "SRV", name: "_sip._tcp.a.com", ttl: 1, data: { priority: 10, weight: 5, port: 5060, target: "sip.a.com" } });
  });

  it("edits one record with PATCH and deletes one record", async () => {
    let f = stubFetch();
    await send("PATCH", `/api/zones/${ZONE}/dns_records/${REC}`, { content: "192.0.2.9", ttl: 300 });
    expect(sent(f)).toEqual({ url: `${CF}/zones/${ZONE}/dns_records/${REC}`, method: "PATCH", body: { content: "192.0.2.9", ttl: 300 } });
    f = stubFetch();
    await send("DELETE", `/api/zones/${ZONE}/dns_records/${REC}`);
    expect(sent(f)).toEqual({ url: `${CF}/zones/${ZONE}/dns_records/${REC}`, method: "DELETE", body: undefined });
  });

  it.each([
    ["POST", `/api/zones/${ZONE}/dns_records`, { type: "PTR", name: "a", content: "b" }],
    ["POST", `/api/zones/${ZONE}/dns_records`, { type: "A", content: "b" }],
    ["POST", `/api/zones/${ZONE}/dns_records`, { type: "A", name: "a" }],
    ["POST", `/api/zones/${ZONE}/dns_records`, { type: "A", name: "a", content: "b", ttl: 5 }],
    ["POST", `/api/zones/${ZONE}/dns_records`, { type: "A", name: "a", content: "b", proxied: "yes" }],
    ["POST", `/api/zones/${ZONE}/dns_records`, { type: "MX", name: "a", content: "b", priority: 70000 }],
    ["PATCH", `/api/zones/${ZONE}/dns_records/${REC}`, {}],
    ["PATCH", `/api/zones/${ZONE}/dns_records/nope`, { content: "x" }],
    ["DELETE", `/api/zones/${ZONE}/dns_records/nope`, undefined],
  ])("rejects %s %s %j", async (method, path, body) => {
    const f = stubFetch();
    expect((await send(method, path, body)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("requires credentials", async () => {
    const f = stubFetch();
    expect((await send("POST", `/api/zones/${ZONE}/dns_records`, { type: "A", name: "a", content: "b" }, {})).status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });

  it("lists records 100 per page", async () => {
    const f = stubFetch();
    await send("GET", `/api/zones/${ZONE}/dns_records?page=3`);
    expect(sent(f).url).toBe(`${CF}/zones/${ZONE}/dns_records?page=3&per_page=100`);
  });
});
