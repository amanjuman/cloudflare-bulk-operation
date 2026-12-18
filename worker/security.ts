import type { MiddlewareHandler } from "hono";
import { errorResponse } from "./envelope";
import type { Env } from "./index";

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const HARDENING: Record<string, string> = {
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

/** Returns a copy of `res` with the security headers set. */
export function applySecurityHeaders(res: Response, opts: { csp: boolean }): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(HARDENING)) out.headers.set(k, v);
  if (opts.csp) out.headers.set("Content-Security-Policy", CSP);
  return out;
}

// Vite's dev server injects an inline script for React refresh, which the CSP would block.
const CSP_ENABLED = import.meta.env?.MODE !== "development";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Credentials must never travel over plain HTTP: redirect to HTTPS (local development excepted)
 * (securityHeaders adds HSTS so browsers stay on HTTPS). Matters for copies deployed on a custom domain.
 */
export function httpsOnly(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const url = new URL(c.req.url);
    if (LOCAL_HOSTS.has(url.hostname)) return next();
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return c.redirect(url.toString(), 301);
    }
    await next();
  };
}

export function securityHeaders(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    await next();
    const res = applySecurityHeaders(c.res, { csp: CSP_ENABLED });
    if (c.req.path.startsWith("/api/")) res.headers.set("Cache-Control", "no-store");
    const url = new URL(c.req.url);
    if (url.protocol === "https:" && !LOCAL_HOSTS.has(url.hostname)) {
      res.headers.set("Strict-Transport-Security", "max-age=31536000");
    }
    c.res = undefined;
    c.res = res;
  };
}

/**
 * Only the app's own page may call the API from a browser: other websites cannot use the relay
 * with a visitor's browser. Browsers send Sec-Fetch-Site on every fetch; Origin is checked too
 * when present. This is not a defence against non-browser clients, which can send any headers;
 * they still need their own Cloudflare credentials and can only reach the fixed routes.
 */
export function sameOrigin(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const site = c.req.header("Sec-Fetch-Site");
    const origin = c.req.header("Origin");
    const ownOrigin = new URL(c.req.url).origin;
    const originOk = origin === undefined ? site === "same-origin" : origin === ownOrigin;
    const siteOk = site === undefined ? origin !== undefined : site === "same-origin";
    if (!originOk || !siteOk) return errorResponse(403, "cross_site", "Cross-site requests are not allowed");
    await next();
  };
}

export function rateLimit(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const key = c.req.header("CF-Connecting-IP") ?? "unknown";
    const { success } = await c.env.RATE_LIMITER.limit({ key });
    if (!success) {
      const res = errorResponse(429, "rate_limited", "Too many requests from this address. Wait a few seconds and try again.");
      res.headers.set("Retry-After", "10");
      return res;
    }
    await next();
  };
}
