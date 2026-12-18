import type { MiddlewareHandler } from "hono";
import { errorResponse } from "./envelope";

export type Credentials = { kind: "token"; token: string } | { kind: "key"; email: string; key: string };

/** Reads the visitor's Cloudflare credentials from the request headers. Never stored or logged. */
export function readCredentials(h: Headers): Credentials | null {
  const auth = h.get("Authorization");
  if (auth !== null) {
    const m = /^Bearer\s+(.*)$/i.exec(auth);
    const token = m?.[1]?.trim() ?? "";
    if (token === "" || /\s/.test(token)) return null;
    return { kind: "token", token };
  }
  const email = h.get("X-Auth-Email")?.trim() ?? "";
  const key = h.get("X-Auth-Key")?.trim() ?? "";
  if (!email.includes("@") || key === "" || /\s/.test(key)) return null;
  return { kind: "key", email, key };
}

export function cloudflareAuthHeaders(c: Credentials): Record<string, string> {
  return c.kind === "token" ? { Authorization: `Bearer ${c.token}` } : { "X-Auth-Email": c.email, "X-Auth-Key": c.key };
}

export type CredsVars = { Variables: { creds: Credentials } };

export function requireCredentials(): MiddlewareHandler<CredsVars> {
  return async (c, next) => {
    const creds = readCredentials(c.req.raw.headers);
    if (!creds) return errorResponse(401, "missing_credentials", "Missing Cloudflare credentials");
    c.set("creds", creds);
    await next();
  };
}
