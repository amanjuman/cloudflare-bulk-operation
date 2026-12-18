import { Hono } from "hono";
import { cfFetch } from "../cloudflare";
import { requireCredentials, type CredsVars } from "../credentials";
import { errorResponse } from "../envelope";
import type { Env } from "../index";
import { parsePage } from "./accounts";

/** Cloudflare account and zone IDs are 32 lowercase hex characters. */
const ID = /^[0-9a-f]{32}$/;

export const zones = new Hono<{ Bindings: Env } & CredsVars>();

zones.get("/zones", requireCredentials(), (c) => {
  const account = c.req.query("account") ?? "";
  if (!ID.test(account)) return errorResponse(400, "invalid_account", "Invalid account");
  const page = parsePage(c.req.query("page"));
  if (page === null) return errorResponse(400, "invalid_page", "Invalid page");
  return cfFetch(c.get("creds"), "GET", "/zones", {
    query: { "account.id": account, page: String(page), per_page: "50" },
  });
});

const zone = new Hono<{ Bindings: Env } & CredsVars & { Variables: { zone: string } }>();

zone.use("*", async (c, next) => {
  const id = c.req.param("zone") ?? "";
  if (!ID.test(id)) return errorResponse(400, "invalid_zone", "Invalid zone");
  c.set("zone", id);
  await next();
});
zone.use("*", requireCredentials());

zone.get("/dns_records", (c) => {
  const page = parsePage(c.req.query("page"));
  if (page === null) return errorResponse(400, "invalid_page", "Invalid page");
  return cfFetch(c.get("creds"), "GET", `/zones/${c.get("zone")}/dns_records`, {
    query: { page: String(page), per_page: "50" },
  });
});

zone.get("/redirects", (c) =>
  cfFetch(c.get("creds"), "GET", `/zones/${c.get("zone")}/rulesets/phases/http_request_dynamic_redirect/entrypoint`),
);

zone.get("/settings/ssl", (c) => cfFetch(c.get("creds"), "GET", `/zones/${c.get("zone")}/settings/ssl`));

zones.route("/zones/:zone", zone);
