import { ApiError, apiFetch } from "./api";
import type { Credentials } from "./credentials";
import type { DnsRecord, Zone } from "./dns";
import { withRetry } from "./runner";

export type Status = 301 | 302 | 307 | 308;
export type Field = "host" | "path" | "url" | "query" | "country";
export type CondOp = "eq" | "ne" | "contains" | "starts" | "ends" | "wildcard";
export type Cond = { join: "and" | "or"; field: Field; op: CondOp; value: string };
export type Spec =
  | { kind: "whole"; target: string; status: Status; keepPath: boolean; includeWww: boolean }
  | { kind: "wwwToRoot" | "rootToWww"; status: Status }
  | { kind: "custom"; conditions: Cond[]; target: string; status: Status; preserveQuery: boolean };

export type Rule = {
  expression: string;
  description: string;
  action: "redirect";
  enabled: boolean;
  action_parameters: { from_value: { status_code: number; target_url: { value?: string; expression?: string }; preserve_query_string?: boolean } };
};
export type ExistingRule = { id: string; expression: string; description: string; rulesetId: string; rule?: Rule };
export type ZoneRules = { rulesetId: string; rules: ExistingRule[] } | null;

export const FIELD_LABEL: Record<Field, string> = { host: "Hostname", path: "URL path", url: "Full URL", query: "Query string", country: "Country" };
export const OP_LABEL: Record<CondOp, string> = { eq: "equals", ne: "does not equal", contains: "contains", starts: "starts with", ends: "ends with", wildcard: "matches wildcard" };
const FIELD: Record<Field, string> = { host: "http.host", path: "http.request.uri.path", url: "http.request.full_uri", query: "http.request.uri.query", country: "ip.src.country" };
export const APP_PREFIX = "cfbm:";

const str = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const at = (v: string, domain: string) => v.replaceAll("@", domain);

function cond(c: Cond, domain: string): string {
  const f = FIELD[c.field];
  const v = str(at(c.value, domain));
  switch (c.op) {
    case "eq": return `${f} eq ${v}`;
    case "ne": return `${f} ne ${v}`;
    case "contains": return `${f} contains ${v}`;
    case "starts": return `starts_with(${f}, ${v})`;
    case "ends": return `ends_with(${f}, ${v})`;
    case "wildcard": return `${f} wildcard ${v}`;
  }
}

/** Joins conditions the way Cloudflare reads them: AND binds tighter than OR. */
function customExpression(conds: Cond[], domain: string): string {
  const groups: string[][] = [];
  conds.forEach((c, i) => {
    if (i === 0 || c.join === "or") groups.push([]);
    groups.at(-1)!.push(cond(c, domain));
  });
  return groups.map((g) => `(${g.join(" and ")})`).join(" or ");
}

const hostExpr = (hosts: string[]) => `(${hosts.map((h) => `http.host eq ${str(h)}`).join(" or ")})`;
const keepPathTarget = (base: string) => ({ expression: `concat(${str(base.replace(/\/+$/, ""))}, http.request.uri.path)` });

export function buildRule(spec: Spec, domain: string): Rule {
  let expression: string;
  let target: { value?: string; expression?: string };
  let preserve: boolean;
  let what: string;
  if (spec.kind === "whole") {
    expression = hostExpr(spec.includeWww ? [domain, `www.${domain}`] : [domain]);
    const t = at(spec.target.trim(), domain);
    target = spec.keepPath ? keepPathTarget(t) : { value: t };
    preserve = spec.keepPath;
    what = "whole domain";
  } else if (spec.kind !== "custom") {
    const www = `www.${domain}`;
    expression = hostExpr([spec.kind === "wwwToRoot" ? www : domain]);
    target = keepPathTarget(`https://${spec.kind === "wwwToRoot" ? domain : www}`);
    preserve = true;
    what = spec.kind === "wwwToRoot" ? "www to root" : "root to www";
  } else {
    expression = customExpression(spec.conditions, domain);
    target = { value: at(spec.target.trim(), domain) };
    preserve = spec.preserveQuery;
    what = "custom";
  }
  return {
    expression,
    description: `${APP_PREFIX} ${what} ${domain}`,
    action: "redirect",
    enabled: true,
    action_parameters: { from_value: { status_code: spec.status, target_url: target, preserve_query_string: preserve } },
  };
}

/** Hostnames that need a proxied DNS record for the redirect to run. */
export function hostsFor(spec: Spec, domain: string): string[] {
  if (spec.kind === "whole") return spec.includeWww ? [domain, `www.${domain}`] : [domain];
  if (spec.kind === "wwwToRoot") return [`www.${domain}`];
  if (spec.kind !== "custom") return [domain];
  return spec.conditions.filter((c) => c.field === "host" && c.op === "eq" && c.value.trim()).map((c) => at(c.value.trim().toLowerCase(), domain));
}

export const sameSource = (a: string, b: string) => {
  const n = (s: string) => s.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim();
  return n(a) === n(b);
};

export type PlanItem =
  | { action: "placeholder"; zoneId: string; domain: string; host: string }
  | { action: "init" | "add"; zoneId: string; domain: string; rule: Rule; rulesetId?: string }
  | { action: "replace"; zoneId: string; domain: string; rule: Rule; rulesetId: string; ruleId: string; before: string }
  | { action: "skip"; zoneId: string; domain: string; reason: string };

export function planRedirects(
  spec: Spec,
  zones: Zone[],
  existing: Record<string, ZoneRules>,
  records: DnsRecord[],
  opts: { existing: "replace" | "skip" | "add"; placeholders: boolean },
): { items: PlanItem[]; warnings: string[] } {
  return planRules((z) => buildRule(spec, z.name), (z) => hostsFor(spec, z.name), zones, existing, records, opts);
}

/** Hostnames named with `http.host eq "…"` in an expression. */
export function hostsFromExpression(expression: string): string[] {
  return [...expression.matchAll(/http\.host eq "([^"\\]+)"/g)].map((m) => m[1]!.toLowerCase());
}

export function planRules(
  ruleFor: (z: Zone) => Rule,
  hostsOf: (z: Zone) => string[],
  zones: Zone[],
  existing: Record<string, ZoneRules>,
  records: DnsRecord[],
  opts: { existing: "replace" | "skip" | "add"; placeholders: boolean },
): { items: PlanItem[]; warnings: string[] } {
  const items: PlanItem[] = [];
  const warnings: string[] = [];
  for (const z of zones) {
    const rule = ruleFor(z);
    const rules = existing[z.id] ?? null;
    const match = rules?.rules.find((r) => sameSource(r.expression, rule.expression));
    if (match && opts.existing === "skip") {
      items.push({ action: "skip", zoneId: z.id, domain: z.name, reason: "a redirect for the same source already exists" });
      continue;
    }
    for (const host of hostsOf(z)) {
      const onHost = records.filter((r) => r.zoneId === z.id && r.name.toLowerCase() === host && ["A", "AAAA", "CNAME"].includes(r.type));
      if (onHost.length === 0) {
        if (opts.placeholders) items.push({ action: "placeholder", zoneId: z.id, domain: z.name, host });
        else warnings.push(`${z.name}: ${host} has no DNS record; the redirect will not run until it has a proxied one.`);
      } else if (!onHost.some((r) => r.proxied)) {
        warnings.push(`${z.name}: ${host} has a DNS record that is not proxied; the redirect will not run until it is proxied.`);
      }
    }
    if (!rules) items.push({ action: "init", zoneId: z.id, domain: z.name, rule });
    else if (match && opts.existing === "replace") {
      items.push({ action: "replace", zoneId: z.id, domain: z.name, rule, rulesetId: rules.rulesetId, ruleId: match.id, before: match.description || match.expression });
    } else items.push({ action: "add", zoneId: z.id, domain: z.name, rule, rulesetId: rules.rulesetId });
  }
  return { items, warnings };
}

/** Copies a rule to another domain: the source domain name is swapped in the condition and description. */
export function copyRuleTo(rule: Rule, from: string, to: string): Rule {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The domain or a subdomain of it, but not a longer name like a.com.example or xa.com.
  const swap = (s: string) => s.replace(new RegExp(`(?<![\\w-])${esc}(?![\\w-]|\\.[\\w-])`, "gi"), to);
  const t = rule.action_parameters.from_value.target_url;
  const target = t.value !== undefined ? { value: swap(t.value) } : t.expression !== undefined ? { expression: swap(t.expression) } : t;
  return {
    ...rule,
    expression: swap(rule.expression),
    description: swap(rule.description || `${APP_PREFIX} copied`),
    action_parameters: { from_value: { ...rule.action_parameters.from_value, target_url: target } },
  };
}

type ApiRule = { id: string; expression: string; description?: string; enabled?: boolean; action?: string; action_parameters?: Rule["action_parameters"] };

export async function loadZoneRules(zones: Zone[], credentials?: Credentials): Promise<Record<string, ZoneRules>> {
  const out: Record<string, ZoneRules> = {};
  for (const z of zones) {
    try {
      const { result } = await withRetry(() => apiFetch<{ id: string; rules?: ApiRule[] }>("GET", `/api/zones/${z.id}/redirects`, { credentials }));
      out[z.id] = {
        rulesetId: result.id,
        rules: (result.rules ?? []).map((r) => ({
          id: r.id, expression: r.expression, description: r.description ?? "", rulesetId: result.id,
          rule: { expression: r.expression, description: r.description ?? "", action: "redirect", enabled: r.enabled ?? true,
            action_parameters: r.action_parameters ?? { from_value: { status_code: 301, target_url: {} } } },
        })),
      };
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) out[z.id] = null;
      else throw err;
    }
  }
  return out;
}

export type RedirectRow = {
  id: string; zoneId: string; domain: string; rulesetId: string; ruleId: string;
  from: string; to: string; status: number; enabled: boolean; madeBy: string; rule: Rule;
};

export function toRows(zones: Zone[], rules: Record<string, ZoneRules>): RedirectRow[] {
  return zones.flatMap((z) =>
    (rules[z.id]?.rules ?? []).map((r) => {
      const fv = r.rule!.action_parameters.from_value;
      return {
        id: `${z.id}:${r.id}`, zoneId: z.id, domain: z.name, rulesetId: r.rulesetId, ruleId: r.id,
        from: r.expression, to: fv.target_url.value ?? fv.target_url.expression ?? "", status: fv.status_code,
        enabled: r.rule!.enabled, madeBy: r.description.startsWith(APP_PREFIX) ? "this app" : "elsewhere", rule: r.rule!,
      };
    }),
  );
}
