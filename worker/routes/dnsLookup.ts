import { Hono } from "hono";
import { requireCredentials, type CredsVars } from "../credentials";
import { errorResponse } from "../envelope";
import type { Env } from "../index";

/**
 * Read-only DNS lookups for the TXT & SPF check (following SPF includes, checking MX hosts exist).
 * Only Cloudflare's public resolver is asked, only for a validated host name and a fixed set of
 * record types, and no credentials are passed on. Credentials are still required, so the route
 * only serves the app's own connected users.
 */
const TYPES = new Set(["TXT", "MX", "A", "AAAA"]);
const HOST = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export const dnsLookup = new Hono<{ Bindings: Env } & CredsVars>();

dnsLookup.get("/dns_lookup", requireCredentials(), async (c) => {
  const name = (c.req.query("name") ?? "").trim().toLowerCase().replace(/\.$/, "");
  const type = c.req.query("type") ?? "";
  if (!HOST.test(name) || !TYPES.has(type)) return errorResponse(400, "invalid_query", "name must be a host name and type one of TXT, MX, A, AAAA");
  const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, { headers: { Accept: "application/dns-json" } });
  if (!res.ok) return errorResponse(502, "lookup_failed", `DNS lookup failed (${res.status})`);
  const body = (await res.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
  const want = { TXT: 16, MX: 15, A: 1, AAAA: 28 }[type as "TXT"];
  const answers = (body.Answer ?? []).filter((a) => a.type === want).map((a) => a.data);
  return c.json({ success: true, errors: [], messages: [], result: { status: body.Status ?? 2, answers } });
});
