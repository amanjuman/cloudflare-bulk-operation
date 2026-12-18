import { Hono } from "hono";
import { cfFetch } from "../cloudflare";
import { requireCredentials, type CredsVars } from "../credentials";
import { errorResponse } from "../envelope";
import type { Env } from "../index";

/** Parses a 1-based page number (1..1000). Missing means 1; anything else invalid is null. */
export function parsePage(raw: string | undefined): number | null {
  if (raw === undefined) return 1;
  if (!/^\d{1,4}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= 1000 ? n : null;
}

export const accounts = new Hono<{ Bindings: Env } & CredsVars>();

accounts.get("/accounts", requireCredentials(), (c) => {
  const page = parsePage(c.req.query("page"));
  if (page === null) return errorResponse(400, "invalid_page", "Invalid page");
  return cfFetch(c.get("creds"), "GET", "/accounts", { query: { page: String(page), per_page: "50" } });
});
