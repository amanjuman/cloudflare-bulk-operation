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

const STATUS_CODES = new Set([301, 302, 303, 307, 308]);

/** Checks a Single Redirect rule and keeps only the fields Cloudflare needs. */
function cleanRule(b: Record<string, unknown> | null): Record<string, unknown> | string {
  if (!b) return "Invalid request body";
  if (typeof b.expression !== "string" || b.expression.length < 1 || b.expression.length > 4096) return "Invalid rule expression";
  if (b.action !== "redirect") return "Only redirect rules are allowed";
  if (b.description !== undefined && (typeof b.description !== "string" || b.description.length > 500)) return "Invalid description";
  if (b.enabled !== undefined && typeof b.enabled !== "boolean") return "Invalid enabled flag";
  const from = (b.action_parameters as { from_value?: Record<string, unknown> } | undefined)?.from_value;
  if (typeof from !== "object" || from === null) return "Missing redirect settings";
  if (typeof from.status_code !== "number" || !STATUS_CODES.has(from.status_code)) return "Status code must be 301, 302, 303, 307 or 308";
  const t = from.target_url as Record<string, unknown> | undefined;
  let target: Record<string, string>;
  if (typeof t?.value === "string" && /^https?:\/\/[^\s]{1,4000}$/i.test(t.value)) target = { value: t.value };
  // The only dynamic target the app builds: an http(s) base followed by the request path.
  else if (typeof t?.expression === "string" && t.expression.length <= 4096 && /^concat\("https?:\/\/(?:[^"\\\s]|\\.)+", http\.request\.uri\.path\)$/i.test(t.expression)) target = { expression: t.expression };
  else return "Target must be an http(s) URL or an expression";
  const fromValue: Record<string, unknown> = { status_code: from.status_code, target_url: target };
  if (from.preserve_query_string !== undefined) {
    if (typeof from.preserve_query_string !== "boolean") return "Invalid preserve_query_string";
    fromValue.preserve_query_string = from.preserve_query_string;
  }
  const rule: Record<string, unknown> = { expression: b.expression };
  if (b.description !== undefined) rule.description = b.description;
  rule.action = "redirect";
  if (b.enabled !== undefined) rule.enabled = b.enabled;
  rule.action_parameters = { from_value: fromValue };
  return rule;
}

const ENTRYPOINT = (z: string) => `/zones/${z}/rulesets/phases/http_request_dynamic_redirect/entrypoint`;

zone.post("/redirects/init", async (c) => {
  const rule = cleanRule(await readJson(c));
  if (typeof rule === "string") return errorResponse(400, "invalid_rule", rule);
  const existing = await cfFetch(c.get("creds"), "GET", ENTRYPOINT(c.get("zone")));
  if (existing.status === 200) return errorResponse(409, "ruleset_exists", "This domain already has redirect rules; add to them instead.");
  if (existing.status !== 404) return existing;
  return cfFetch(c.get("creds"), "PUT", ENTRYPOINT(c.get("zone")), { body: { rules: [rule] } });
});

const ruleIds = async (c: { req: { param: (k: string) => string | undefined } }, next: () => Promise<void>) => {
  if (!ID.test(c.req.param("ruleset") ?? "")) return errorResponse(400, "invalid_ruleset_id", "Invalid ruleset id");
  const rule = c.req.param("rule");
  if (rule !== undefined && !ID.test(rule)) return errorResponse(400, "invalid_rule_id", "Invalid rule id");
  await next();
};

zone.post("/redirects/:ruleset/rules", ruleIds, async (c) => {
  const rule = cleanRule(await readJson(c));
  if (typeof rule === "string") return errorResponse(400, "invalid_rule", rule);
  return cfFetch(c.get("creds"), "POST", `/zones/${c.get("zone")}/rulesets/${c.req.param("ruleset")}/rules`, { body: rule });
});

zone.patch("/redirects/:ruleset/rules/:rule", ruleIds, async (c) => {
  const rule = cleanRule(await readJson(c));
  if (typeof rule === "string") return errorResponse(400, "invalid_rule", rule);
  return cfFetch(c.get("creds"), "PATCH", `/zones/${c.get("zone")}/rulesets/${c.req.param("ruleset")}/rules/${c.req.param("rule")}`, { body: rule });
});

zone.delete("/redirects/:ruleset/rules/:rule", ruleIds, (c) =>
  cfFetch(c.get("creds"), "DELETE", `/zones/${c.get("zone")}/rulesets/${c.req.param("ruleset")}/rules/${c.req.param("rule")}`),
);

zone.delete("/", (c) => cfFetch(c.get("creds"), "DELETE", `/zones/${c.get("zone")}`));

zone.patch("/", async (c) => {
  const body = await readJson(c);
  if (typeof body?.paused !== "boolean") return errorResponse(400, "invalid_body", "Send paused: true or false");
  return cfFetch(c.get("creds"), "PATCH", `/zones/${c.get("zone")}`, { body: { paused: body.paused } });
});

/** Zone settings the app may change, with the only values it may set. */
const SETTINGS: Record<string, readonly string[]> = {
  development_mode: ["on", "off"],
  ssl: ["off", "flexible", "full", "strict"],
  always_use_https: ["on", "off"],
  automatic_https_rewrites: ["on", "off"],
  min_tls_version: ["1.0", "1.1", "1.2", "1.3"],
};
const knownSetting = (name: string | undefined): name is string => name !== undefined && Object.hasOwn(SETTINGS, name);

zone.get("/settings/:setting", (c) => {
  const name = c.req.param("setting");
  if (!knownSetting(name)) return errorResponse(404, "not_found", "Not found");
  return cfFetch(c.get("creds"), "GET", `/zones/${c.get("zone")}/settings/${name}`);
});

zone.patch("/settings/:setting", async (c) => {
  const name = c.req.param("setting");
  if (!knownSetting(name)) return errorResponse(404, "not_found", "Not found");
  const body = await readJson(c);
  if (!body || typeof body.value !== "string" || !SETTINGS[name]!.includes(body.value)) return errorResponse(400, "invalid_value", `Value must be one of: ${SETTINGS[name]!.join(", ")}`);
  return cfFetch(c.get("creds"), "PATCH", `/zones/${c.get("zone")}/settings/${name}`, { body: { value: body.value } });
});

/** Cloudflare DMARC Management (Email > DMARC Management). Only `enabled` is passed on. */
zone.get("/dmarc_management", (c) => cfFetch(c.get("creds"), "GET", `/zones/${c.get("zone")}/email/auth/dmarc-reports`));

zone.patch("/dmarc_management", async (c) => {
  const body = await readJson(c);
  if (!body || typeof body.enabled !== "boolean") return errorResponse(400, "invalid_value", "enabled must be true or false");
  return cfFetch(c.get("creds"), "PATCH", `/zones/${c.get("zone")}/email/auth/dmarc-reports`, { body: { enabled: body.enabled } });
});

/** Cloudflare Email Sending onboarding. Only the domain name is passed on; sending ids must be UUIDs. */
const SENDING = (z: string) => `/zones/${z}/email/sending/subdomains`;
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

zone.get("/email_sending", (c) => cfFetch(c.get("creds"), "GET", SENDING(c.get("zone"))));

for (const [path, suffix] of [["/email_sending/preview", "/preview"], ["/email_sending", ""]] as const) {
  zone.post(path, async (c) => {
    const body = await readJson(c);
    const name = typeof body?.name === "string" ? body.name.trim().toLowerCase() : "";
    if (!DOMAIN.test(name)) return errorResponse(400, "invalid_name", "name must be a domain name");
    return cfFetch(c.get("creds"), "POST", `${SENDING(c.get("zone"))}${suffix}`, { body: { name } });
  });
}

zone.use("/email_sending/:sub/*", async (c, next) => (UUID.test(c.req.param("sub") ?? "") ? next() : errorResponse(400, "invalid_id", "invalid sending domain id")));
zone.use("/email_sending/:sub", async (c, next) => (UUID.test(c.req.param("sub") ?? "") ? next() : errorResponse(400, "invalid_id", "invalid sending domain id")));
zone.get("/email_sending/:sub/dns_status", (c) => cfFetch(c.get("creds"), "GET", `${SENDING(c.get("zone"))}/${c.req.param("sub")}/dns/status`));
zone.post("/email_sending/:sub/dns", (c) => cfFetch(c.get("creds"), "POST", `${SENDING(c.get("zone"))}/${c.req.param("sub")}/dns`));
zone.delete("/email_sending/:sub", (c) => cfFetch(c.get("creds"), "DELETE", `${SENDING(c.get("zone"))}/${c.req.param("sub")}`));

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
