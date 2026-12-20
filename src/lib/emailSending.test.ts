import { afterEach, describe, expect, it, vi } from "vitest";
import { blocking, explain, onboard, type DnsError } from "./emailSending";

const ok = (result: unknown) => Response.json({ success: true, errors: [], messages: [], result });
const fail = (status: number, code: number, message: string) => Response.json({ success: false, errors: [{ code, message }], messages: [], result: null }, { status });
const Z = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SUB = "3f1c2a90-5b6d-4e7f-8a9b-0c1d2e3f4a5b";

function cf(handler: (method: string, path: string) => Response) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = String(input);
    calls.push(`${method} ${path}`);
    return handler(method, path);
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe("email sending", () => {
  it("explains Cloudflare's DNS problem codes in plain words", () => {
    expect(explain({ code: "mx.foreign" })).toMatch(/MX record.*another mail provider/);
    expect(explain({ code: "spf.multiple" })).toMatch(/more than one SPF/);
    expect(explain({ code: "something.new" })).toBe("something.new");
  });

  it("knows which problems Cloudflare's DNS fix cannot solve", () => {
    const e = (code: string): DnsError => ({ code });
    expect(blocking([e("mx.missing"), e("dkim.missing")])).toEqual([]);
    expect(blocking([e("mx.missing"), e("mx.foreign"), e("dmarc.incompatible")]).map((x) => x.code)).toEqual(["mx.foreign", "dmarc.incompatible"]);
  });

  it("onboards: creates the sending domain, then adds missing DNS records and reports the final status", async () => {
    let fixed = false;
    const calls = cf((method, path) => {
      if (method === "POST" && path.endsWith("/email_sending")) return ok({ id: SUB, name: "a.com", enabled: true });
      if (path.endsWith("/dns_status")) return ok({ status: "unconfigured", errors: [{ code: "mx.missing" }], records: [] });
      if (path.endsWith("/dns")) { fixed = true; return ok({ status: "ready", errors: [], records: [] }); }
      return fail(404, 0, "no");
    });
    expect(await onboard(Z, "a.com", { kind: "token", token: "t" })).toEqual({ status: "ready", problems: [] });
    expect(fixed).toBe(true);
    expect(calls).toEqual([`POST /api/zones/${Z}/email_sending`, `GET /api/zones/${Z}/email_sending/${SUB}/dns_status`, `POST /api/zones/${Z}/email_sending/${SUB}/dns`]);
  });

  it("does not try to fix DNS when a problem needs manual cleanup, and says what it is", async () => {
    const calls = cf((method, path) => {
      if (method === "POST" && path.endsWith("/email_sending")) return ok({ tag: SUB.replaceAll("-", ""), name: "a.com", enabled: true });
      return ok({ status: "misconfigured", errors: [{ code: "mx.foreign" }], records: [] });
    });
    const r = await onboard(Z, "a.com", { kind: "token", token: "t" });
    expect(r.status).toBe("misconfigured");
    expect(r.problems[0]).toMatch(/another mail provider/);
    expect(calls.some((c) => c.endsWith("/dns"))).toBe(false);
  });

  it("treats an already-onboarded domain as fine: finds it and checks its DNS", async () => {
    const calls = cf((method, path) => {
      if (method === "POST" && path.endsWith("/email_sending")) return fail(409, 2009, "Subdomain already exists");
      if (method === "GET" && path.endsWith("/email_sending")) return ok([{ id: SUB, name: "a.com", enabled: true }]);
      return ok({ status: "ready", errors: [], records: [] });
    });
    expect(await onboard(Z, "a.com", { kind: "token", token: "t" })).toEqual({ status: "ready", problems: [] });
    expect(calls).toEqual([`POST /api/zones/${Z}/email_sending`, `GET /api/zones/${Z}/email_sending`, `GET /api/zones/${Z}/email_sending/${SUB}/dns_status`]);
  });

  it("throws Cloudflare's message when creating fails", async () => {
    cf(() => fail(403, 2067, "Wildcard Email Sending is not enabled for this account."));
    await expect(onboard(Z, "a.com", { kind: "token", token: "t" })).rejects.toThrow(/not enabled/);
  });
});
