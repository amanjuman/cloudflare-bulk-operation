import { describe, expect, it, vi } from "vitest";
import app from "../index";
import { applySecurityHeaders } from "../security";
import { makeEnv, req, SAME_ORIGIN } from "./helpers";

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; " +
  "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const COMMON = {
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

describe("applySecurityHeaders", () => {
  it("adds CSP and the hardening headers", () => {
    const res = applySecurityHeaders(new Response("x"), { csp: true });
    expect(res.headers.get("content-security-policy")).toBe(CSP);
    for (const [k, v] of Object.entries(COMMON)) expect(res.headers.get(k)).toBe(v);
  });

  it("leaves CSP out when asked, keeping the rest", () => {
    const res = applySecurityHeaders(new Response("x"), { csp: false });
    expect(res.headers.has("content-security-policy")).toBe(false);
    for (const [k, v] of Object.entries(COMMON)) expect(res.headers.get(k)).toBe(v);
  });
});

describe("security middleware", () => {
  it("adds security headers to static asset responses, without CORS", async () => {
    const res = await app.fetch(req("/"), makeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toBe(CSP);
    expect(res.headers.has("access-control-allow-origin")).toBe(false);
  });

  it("marks /api responses no-store and adds security headers", async () => {
    const res = await app.fetch(req("/api/nope", { headers: SAME_ORIGIN }), makeEnv());
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("same-origin guard", () => {
  const expect403 = async (headers: Record<string, string>, method = "GET") => {
    const res = await app.fetch(req("/api/accounts", { method, headers }), makeEnv());
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      success: false,
      errors: [{ code: 403, message: "Cross-site requests are not allowed" }],
    });
    expect(res.headers.has("access-control-allow-origin")).toBe(false);
  };

  it("lets Sec-Fetch-Site: same-origin through", async () => {
    const res = await app.fetch(req("/api/nope", { headers: SAME_ORIGIN }), makeEnv());
    expect(res.status).toBe(404);
  });

  it("lets a matching Origin through when Sec-Fetch-Site is absent", async () => {
    const res = await app.fetch(req("/api/nope", { headers: { Origin: "https://app.test" } }), makeEnv());
    expect(res.status).toBe(404);
  });

  it("refuses Sec-Fetch-Site: cross-site", () => expect403({ "Sec-Fetch-Site": "cross-site" }));
  it("refuses Sec-Fetch-Site: same-site", () => expect403({ "Sec-Fetch-Site": "same-site" }));
  it("refuses a foreign Origin", () => expect403({ Origin: "https://evil.test" }));
  it("refuses a request with neither header", () => expect403({}));
  it("refuses a cross-site preflight", () =>
    expect403({ Origin: "https://evil.test", "Access-Control-Request-Method": "DELETE" }, "OPTIONS"));
  it("refuses a foreign Origin even with Sec-Fetch-Site: same-origin", () =>
    expect403({ "Sec-Fetch-Site": "same-origin", Origin: "https://evil.test" }));

  it("does not guard non-API paths", async () => {
    const res = await app.fetch(req("/some/page"), makeEnv());
    expect(res.status).toBe(200);
  });
});

describe("rate limit", () => {
  it("returns 429 with Retry-After when the per-IP limit is hit", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const env = makeEnv({ RATE_LIMITER: { limit } as unknown as RateLimit });
    const res = await app.fetch(
      req("/api/nope", { headers: { ...SAME_ORIGIN, "CF-Connecting-IP": "203.0.113.9" } }),
      env,
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("10");
    expect(await res.json()).toMatchObject({
      errors: [{ code: 429, message: "Too many requests from this address. Wait a few seconds and try again." }],
    });
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.9" });
  });

  it("uses 'unknown' as the key when there is no client IP", async () => {
    const limit = vi.fn(async () => ({ success: true }));
    await app.fetch(req("/api/nope", { headers: SAME_ORIGIN }), makeEnv({ RATE_LIMITER: { limit } as unknown as RateLimit }));
    expect(limit).toHaveBeenCalledWith({ key: "unknown" });
  });

  it("does not rate-limit static assets", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const res = await app.fetch(req("/"), makeEnv({ RATE_LIMITER: { limit } as unknown as RateLimit }));
    expect(res.status).toBe(200);
    expect(limit).not.toHaveBeenCalled();
  });

  it("checks origin before spending rate-limit budget", async () => {
    const limit = vi.fn(async () => ({ success: true }));
    await app.fetch(req("/api/nope", { headers: { "Sec-Fetch-Site": "cross-site" } }), makeEnv({ RATE_LIMITER: { limit } as unknown as RateLimit }));
    expect(limit).not.toHaveBeenCalled();
  });
});
