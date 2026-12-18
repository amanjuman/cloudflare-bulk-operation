import { Hono } from "hono";
import { cfFetch } from "../cloudflare";
import { requireCredentials, type CredsVars } from "../credentials";
import { errorResponse } from "../envelope";
import type { Env } from "../index";
import { DOMAIN } from "../../shared/domain";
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
    query: { page: String(page), per_page: "100" },
  });
});

zone.get("/redirects", (c) =>
  cfFetch(c.get("creds"), "GET", `/zones/${c.get("zone")}/rulesets/phases/http_request_dynamic_redirect/entrypoint`),
);

zone.get("/settings/ssl", (c) => cfFetch(c.get("creds"), "GET", `/zones/${c.get("zone")}/settings/ssl`));



async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

zones.post("/zones", requireCredentials(), async (c) => {
  const body = await readJson(c);
  if (!body) return errorResponse(400, "invalid_body", "Invalid request body");
  const { account, name } = body;
  if (typeof account !== "string" || !ID.test(account)) return errorResponse(400, "invalid_account", "Invalid account");
  if (typeof name !== "string" || !DOMAIN.test(name)) return errorResponse(400, "invalid_domain", "Invalid domain name");
  return cfFetch(c.get("creds"), "POST", "/zones", { body: { name, account: { id: account }, type: "full" } });
});

const DNS_TYPES = new Set(["A", "AAAA", "CNAME", "TXT", "MX", "NS", "SRV", "CAA"]);
const DATA_KEYS = ["priority", "weight", "port", "target", "flags", "tag", "value"];
const int = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** Checks a record body and keeps only record fields. `partial` is for edits, where every field is optional. */
function cleanRecord(b: Record<string, unknown> | null, partial: boolean): Record<string, unknown> | string {
  if (!b) return "Invalid request body";
  const out: Record<string, unknown> = {};
  if ("type" in b || !partial) {
    if (typeof b.type !== "string" || !DNS_TYPES.has(b.type)) return "Unsupported record type";
    out.type = b.type;
  }
  if ("name" in b || !partial) {
    if (typeof b.name !== "string" || b.name.length < 1 || b.name.length > 255) return "Invalid record name";
    out.name = b.name;
  }
  if ("content" in b) {
    if (typeof b.content !== "string" || b.content.length > 4096) return "Invalid record content";
    out.content = b.content;
  }
  if ("data" in b) {
    const d = b.data;
    if (typeof d !== "object" || d === null || Array.isArray(d)) return "Invalid record data";
    const clean: Record<string, unknown> = {};
    for (const k of DATA_KEYS) {
      const v = (d as Record<string, unknown>)[k];
      if (v === undefined) continue;
      if (typeof v !== "string" && typeof v !== "number") return "Invalid record data";
      clean[k] = v;
    }
    out.data = clean;
  }
  if (!partial && out.content === undefined && out.data === undefined) return "A record needs content";
  if ("ttl" in b) {
    if (!(b.ttl === 1 || int(b.ttl, 30, 86400))) return "TTL must be 1 (Auto) or 30 to 86400 seconds";
    out.ttl = b.ttl;
  }
  if ("proxied" in b) {
    if (typeof b.proxied !== "boolean") return "Proxied must be true or false";
    out.proxied = b.proxied;
  }
  if ("priority" in b) {
    if (!int(b.priority, 0, 65535)) return "Priority must be 0 to 65535";
    out.priority = b.priority;
  }
  if ("comment" in b) {
    if (typeof b.comment !== "string" || b.comment.length > 500) return "Invalid comment";
    out.comment = b.comment;
  }
  if (partial && Object.keys(out).length === 0) return "Nothing to change";
  return out;
}

zone.post("/dns_records", async (c) => {
  const rec = cleanRecord(await readJson(c), false);
  if (typeof rec === "string") return errorResponse(400, "invalid_record", rec);
  return cfFetch(c.get("creds"), "POST", `/zones/${c.get("zone")}/dns_records`, { body: rec });
});

const recordId = async (c: { req: { param: (k: string) => string | undefined } }, next: () => Promise<void>) => {
  if (!ID.test(c.req.param("record") ?? "")) return errorResponse(400, "invalid_record_id", "Invalid record id");
  await next();
};

zone.patch("/dns_records/:record", recordId, async (c) => {
  const rec = cleanRecord(await readJson(c), true);
  if (typeof rec === "string") return errorResponse(400, "invalid_record", rec);
  return cfFetch(c.get("creds"), "PATCH", `/zones/${c.get("zone")}/dns_records/${c.req.param("record")}`, { body: rec });
});

zone.delete("/dns_records/:record", recordId, (c) =>
  cfFetch(c.get("creds"), "DELETE", `/zones/${c.get("zone")}/dns_records/${c.req.param("record")}`),
);

zone.delete("/", (c) => cfFetch(c.get("creds"), "DELETE", `/zones/${c.get("zone")}`));

zone.patch("/", async (c) => {
  const body = await readJson(c);
  if (typeof body?.paused !== "boolean") return errorResponse(400, "invalid_body", "Send paused: true or false");
  return cfFetch(c.get("creds"), "PATCH", `/zones/${c.get("zone")}`, { body: { paused: body.paused } });
});

zone.patch("/settings/development_mode", async (c) => {
  const body = await readJson(c);
  if (body?.value !== "on" && body?.value !== "off") return errorResponse(400, "invalid_body", 'Send value: "on" or "off"');
  return cfFetch(c.get("creds"), "PATCH", `/zones/${c.get("zone")}/settings/development_mode`, { body: { value: body.value } });
});

zone.post("/dns_scan", (c) => cfFetch(c.get("creds"), "POST", `/zones/${c.get("zone")}/dns_records/scan/trigger`));

zone.get("/dns_scan", (c) => {
  const page = parsePage(c.req.query("page"));
  if (page === null) return errorResponse(400, "invalid_page", "Invalid page");
  return cfFetch(c.get("creds"), "GET", `/zones/${c.get("zone")}/dns_records/scan/review`, {
    query: { page: String(page), per_page: "100" },
  });
});

const RECORD_FIELDS = ["type", "name", "content", "ttl", "proxied", "priority", "data", "comment", "settings"] as const;
const MAX_ACCEPTS = 500;

zone.post("/dns_scan/accept", async (c) => {
  const body = await readJson(c);
  const list = body?.accepts;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_ACCEPTS) {
    return errorResponse(400, "invalid_body", `Send 1 to ${MAX_ACCEPTS} records to accept`);
  }
  const accepts: Record<string, unknown>[] = [];
  for (const r of list) {
    if (typeof r !== "object" || r === null || typeof r.type !== "string" || typeof r.name !== "string") {
      return errorResponse(400, "invalid_body", "Each record needs a type and a name");
    }
    if (typeof r.content !== "string" && (typeof r.data !== "object" || r.data === null)) {
      return errorResponse(400, "invalid_body", "Each record needs content or data");
    }
    const clean: Record<string, unknown> = {};
    for (const k of RECORD_FIELDS) if (k in r) clean[k] = (r as Record<string, unknown>)[k];
    accepts.push(clean);
  }
  return cfFetch(c.get("creds"), "POST", `/zones/${c.get("zone")}/dns_records/scan/review`, { body: { accepts } });
});

zones.route("/zones/:zone", zone);
