import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { makeEnv, req, SAME_ORIGIN } from "./helpers";

const ACCOUNTS_OK = {
  success: true,
  errors: [],
  messages: [],
  result: [{ id: "a1", name: "Main", type: "standard" }],
  result_info: { page: 1, per_page: 50, count: 1, total_count: 1 },
};

function stubFetch(impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const call = (path: string, headers: Record<string, string> = {}) =>
  app.fetch(
    req(path, {
      headers: {
        ...SAME_ORIGIN,
        "CF-Connecting-IP": "203.0.113.1",
        Cookie: "a=b",
        "X-Forwarded-For": "1.2.3.4",
        ...headers,
      },
    }),
    makeEnv(),
  );

const TOKEN = { Authorization: "Bearer tok" };

afterEach(() => vi.unstubAllGlobals());

describe("GET /api/accounts", () => {
  it("returns 401 without credentials and makes no Cloudflare call", async () => {
    const f = stubFetch(async () => jsonRes(ACCOUNTS_OK));
    const res = await call("/api/accounts");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ success: false, errors: [{ code: "missing_credentials", message: "Missing Cloudflare credentials" }] });
    expect(f).not.toHaveBeenCalled();
  });

  it("relays one call to Cloudflare with only the auth and content-type headers", async () => {
    const f = stubFetch(async () => jsonRes(ACCOUNTS_OK));
    const res = await call("/api/accounts", TOKEN);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ACCOUNTS_OK);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe("https://api.cloudflare.com/client/v4/accounts?page=1&per_page=50");
    expect(init?.method).toBe("GET");
    expect(Object.fromEntries(new Headers(init?.headers).entries())).toEqual({
      authorization: "Bearer tok",
      "content-type": "application/json",
    });
  });

  it("sends e-mail and key headers for global-key credentials", async () => {
    const f = stubFetch(async () => jsonRes(ACCOUNTS_OK));
    await call("/api/accounts", { "X-Auth-Email": "me@x.y", "X-Auth-Key": "KEY" });
    expect(Object.fromEntries(new Headers(f.mock.calls[0]![1]?.headers).entries())).toEqual({
      "x-auth-email": "me@x.y",
      "x-auth-key": "KEY",
      "content-type": "application/json",
    });
  });

  it("passes the page number through", async () => {
    const f = stubFetch(async () => jsonRes(ACCOUNTS_OK));
    await call("/api/accounts?page=3", TOKEN);
    expect(String(f.mock.calls[0]![0])).toBe("https://api.cloudflare.com/client/v4/accounts?page=3&per_page=50");
  });

  it.each(["0", "abc", "1001", "2.5", ""])("rejects page=%s with 400 and no upstream call", async (p) => {
    const f = stubFetch(async () => jsonRes(ACCOUNTS_OK));
    const res = await call(`/api/accounts?page=${p}`, TOKEN);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ errors: [{ code: "invalid_page", message: "Invalid page" }] });
    expect(f).not.toHaveBeenCalled();
  });

  it("passes Cloudflare's error status and body through unchanged", async () => {
    const body = { success: false, errors: [{ code: 9109, message: "Invalid access token" }], messages: [], result: null };
    stubFetch(async () => jsonRes(body, 403));
    const res = await call("/api/accounts", TOKEN);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(body);
  });

  it("turns a non-JSON upstream answer into a 502 envelope", async () => {
    stubFetch(async () => new Response("<html>bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }));
    const res = await call("/api/accounts", TOKEN);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      success: false,
      errors: [{ code: "upstream_invalid", message: "Cloudflare returned an unexpected response (HTTP 502). Try again in a moment." }],
    });
  });

  it("turns JSON without a success flag into a 502 envelope", async () => {
    stubFetch(async () => jsonRes({ hello: "world" }, 200));
    const res = await call("/api/accounts", TOKEN);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ errors: [{ code: "upstream_invalid" }] });
  });

  it("reports an unreachable Cloudflare as 502", async () => {
    stubFetch(async () => {
      throw new TypeError("network down");
    });
    const res = await call("/api/accounts", TOKEN);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      errors: [{ code: "upstream_unreachable", message: "Could not reach Cloudflare. Try again in a moment." }],
    });
  });

  it("reports a timeout as 504", async () => {
    stubFetch(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    const res = await call("/api/accounts", TOKEN);
    expect(res.status).toBe(504);
    expect(await res.json()).toMatchObject({
      errors: [{ code: "upstream_timeout", message: "Cloudflare did not answer within 30 seconds." }],
    });
  });

  it("never echoes the token in error bodies", async () => {
    for (const impl of [
      async () => new Response("oops", { status: 500 }),
      async () => {
        throw new TypeError("x");
      },
    ]) {
      stubFetch(impl);
      const res = await call("/api/accounts", { Authorization: "Bearer SECRET123" });
      expect(await res.text()).not.toContain("SECRET123");
    }
  });
});
