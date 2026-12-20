import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { makeEnv, req, SAME_ORIGIN } from "./helpers";

const TOKEN = { Authorization: "Bearer tok" };
const get = (path: string, headers: Record<string, string> = { ...SAME_ORIGIN, ...TOKEN }) => app.fetch(req(path, { headers }), makeEnv());
function stubDoh(body: unknown = { Status: 0, Answer: [{ name: "a.com", type: 16, data: '"v=spf1 -all"' }] }) {
  const f = vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) => Response.json(body));
  vi.stubGlobal("fetch", f);
  return f;
}
afterEach(() => vi.unstubAllGlobals());

describe("DNS lookup", () => {
  it("asks Cloudflare's public resolver, sends no credentials, and returns status and answers", async () => {
    const f = stubDoh();
    const r = await get("/api/dns_lookup?name=_spf.Google.com&type=TXT");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ success: true, errors: [], messages: [], result: { status: 0, answers: ['"v=spf1 -all"'] } });
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe("https://cloudflare-dns.com/dns-query?name=_spf.google.com&type=TXT");
    expect(new Headers(init?.headers).get("Authorization")).toBeNull();
    expect(new Headers(init?.headers).get("Accept")).toBe("application/dns-json");
  });

  it.each([["name=a.com&type=ANY"], ["name=not%20a%20name&type=TXT"], ["type=TXT"], ["name=a.com"], ["name=http://x&type=A"]])("rejects %s", async (q) => {
    const f = stubDoh();
    expect((await get(`/api/dns_lookup?${q}`)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("is refused to other websites and without credentials", async () => {
    const f = stubDoh();
    expect((await get("/api/dns_lookup?name=a.com&type=TXT", { "Sec-Fetch-Site": "cross-site", ...TOKEN })).status).toBe(403);
    expect((await get("/api/dns_lookup?name=a.com&type=TXT", SAME_ORIGIN)).status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });
});
