import { DEFAULT_POLICY, fqdn, norm, planAdd, type Change, type DnsRecord, type Policy, type RecordInput, type Skip, type Zone } from "./dns";

/**
 * Copying one domain's DNS records to other domains. The old domain's name in values becomes
 * {domain} (and its dashed form, as Microsoft 365 writes it, {domain-dashed}); each is filled in
 * with every new domain's name when the copy is staged.
 */
export type CloneRow = {
  key: string;
  type: string;
  /** Relative to the domain: "@" for the domain itself, "www" for www.<domain>. */
  name: string;
  content: string;
  ttl: number;
  priority?: number;
  proxied: boolean;
  include: boolean;
  /** Content or name differs from the old domain's record. */
  changed: boolean;
  /** Why it is left out, or what to check. Empty when there is nothing to say. */
  note: string;
  /** The old domain's record, as it was. */
  was: string;
};
export type ClonePolicy = "usual" | "skip" | "both";

export const DOMAIN = "{domain}";
export const DASHED = "{domain-dashed}";
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function rewrite(s: string, from: string): string {
  const dashed = from.replaceAll(".", "-");
  return s
    .replace(new RegExp(`(?<![a-z0-9-])${esc(from)}(?![a-z0-9-]|\\.[a-z0-9])`, "gi"), DOMAIN)
    .replace(new RegExp(`(?<![a-z0-9])${esc(dashed)}(?![a-z0-9-])`, "gi"), DASHED);
}

const relative = (name: string, domain: string) => {
  const n = name.toLowerCase().replace(/\.$/, "");
  return n === domain ? "@" : n.endsWith(`.${domain}`) ? n.slice(0, -domain.length - 1) : n;
};

const VERIFY_NAME = /^(_acme-challenge|_github-challenge|_gitlab-pages-verification|_dnsauth|asuid|_amazonses|_cf-custom-hostname)(\.|$)/i;
const VERIFY_TXT = /^(MS=ms\d+|[a-z0-9_-]*verification[=:]|[a-z0-9_-]*verify[=:_]|docusign=)/i;
const DKIM_KEY = /\bv=DKIM1\b|(^|;)\s*k=rsa\s*;|(^|;)\s*p=[A-Za-z0-9+/]{40,}/i;
const CF_REPORTS = /@dmarc-reports\.cloudflare\.net$/i;

function leaveOut(r: DnsRecord, rel: string, text: string): string {
  if (/\.mx\.cloudflare\.net\.?$/i.test(r.content) || /^cf-bounce(\.|$)/i.test(rel) || /^cf\d{4}-\d+\._domainkey$/i.test(rel))
    return "Cloudflare Email Routing or Email Sending record: turn that on for the new domain and Cloudflare adds its own.";
  if (r.type === "NS" && rel === "@") return "The new domain uses its own Cloudflare nameservers.";
  if (VERIFY_NAME.test(rel) || (r.type === "TXT" && VERIFY_TXT.test(text)))
    return "Proves ownership of the old domain only; the service gives a new code for the new domain.";
  if (r.type === "TXT" && DKIM_KEY.test(text))
    return "DKIM key of the old domain: set up DKIM for the new domain with your mail provider and add the key it gives.";
  return "";
}

/** Removes the old domain's Cloudflare DMARC report address from rua/ruf; drops the tag if nothing is left. */
function stripCfReports(text: string): string {
  const tags = text.split(";").map((t) => t.trim()).filter(Boolean);
  const out = tags.flatMap((t) => {
    const m = /^(rua|ruf)\s*=\s*(.*)$/i.exec(t);
    if (!m) return [t];
    const keep = m[2]!.split(",").map((v) => v.trim()).filter((v) => v && !CF_REPORTS.test(v));
    return keep.length ? [`${m[1]}=${keep.join(",")}`] : [];
  });
  return out.join("; ");
}

export function cloneRows(source: DnsRecord[], from: string, replacements: [string, string][] = []): CloneRow[] {
  const domain = from.toLowerCase();
  const extra = (s: string) => replacements.reduce((acc, [f, t]) => (f ? acc.split(f).join(t) : acc), s);
  return source.map((r) => {
    const rel = relative(r.name, domain);
    const text = r.type === "TXT" ? norm("TXT", r.content) : r.content;
    const out = leaveOut(r, rel, text);
    let content = r.content;
    let note = out;
    if (r.type === "TXT" && /^v=DMARC1/i.test(text) && /dmarc-reports\.cloudflare\.net/i.test(text)) {
      content = stripCfReports(text);
      note = "The old domain's Cloudflare DMARC report address was removed: turn on DMARC Management for the new domain.";
    }
    content = extra(rewrite(content, domain));
    const name = extra(rewrite(rel, domain));
    if (!out && /(^|\.)_domainkey(\.|$)/i.test(rel)) note = "DKIM: check this value with your mail provider once the new domain is added there.";
    return {
      key: r.id, type: r.type, name, content, ttl: r.ttl, proxied: r.proxied,
      ...(r.priority === "" ? {} : { priority: r.priority }),
      include: out === "", changed: content !== r.content || name !== rel, note, was: r.content,
    };
  });
}

const POLICIES: Record<ClonePolicy, Record<string, Policy>> = {
  usual: DEFAULT_POLICY,
  skip: Object.fromEntries(Object.keys(DEFAULT_POLICY).map((t) => [t, "skip" as Policy])),
  both: Object.fromEntries(Object.keys(DEFAULT_POLICY).map((t) => [t, "alongside" as Policy])),
};

const fill = (s: string, z: Zone) => s.replaceAll(DASHED, z.name.replaceAll(".", "-")).replaceAll(DOMAIN, z.name);
/** A name can hold only one SPF and one DMARC record, so those replace rather than add. */
const singleKind = (type: string, content: string) => {
  if (type !== "TXT") return null;
  const t = norm("TXT", content).toLowerCase();
  return t.startsWith("v=spf1") ? "v=spf1" : t.startsWith("v=dmarc1") ? "v=dmarc1" : null;
};

export function stageClone(rows: CloneRow[], targets: Zone[], records: DnsRecord[], policy: ClonePolicy): { changes: Change[]; skipped: Skip[] } {
  const changes: Change[] = [];
  const skipped: Skip[] = [];
  for (const z of targets) {
    for (const row of rows.filter((r) => r.include)) {
      const input: RecordInput = { type: row.type, name: fill(row.name, z), content: fill(row.content, z), ttl: row.ttl, proxied: row.proxied, ...(row.priority === undefined ? {} : { priority: row.priority }) };
      const kind = singleKind(input.type, input.content);
      if (!kind) {
        const r = planAdd([input], [z], records, { atInName: false, atInContent: false, policy: POLICIES[policy] });
        changes.push(...r.changes);
        skipped.push(...r.skipped);
        continue;
      }
      const name = fqdn(input.name, z.name);
      const label = `TXT ${name} ${input.content}`;
      const existing = records.filter((r) => r.zoneId === z.id && r.type === "TXT" && r.name.toLowerCase() === name && singleKind("TXT", r.content) === kind);
      if (existing.some((r) => norm("TXT", r.content) === norm("TXT", input.content))) skipped.push({ domain: z.name, label, reason: "already exists" });
      else if (existing.length && policy === "skip") skipped.push({ domain: z.name, label, reason: `the new domain already has a ${kind === "v=spf1" ? "SPF" : "DMARC"} record` });
      else if (existing.length) {
        changes.push({ kind: "update", zoneId: z.id, domain: z.name, recordId: existing[0]!.id, before: existing[0]!, patch: { content: input.content, ttl: input.ttl } });
        for (const r of existing.slice(1)) changes.push({ kind: "delete", zoneId: z.id, domain: z.name, record: r });
      } else changes.push({ kind: "create", zoneId: z.id, domain: z.name, record: { type: "TXT", name, content: input.content, ttl: input.ttl, proxied: false } });
    }
  }
  return { changes, skipped };
}

/**
 * Reads a pasted list of domains to copy to (one per line; commas and spaces also work) and
 * matches it against the account's domains. Links and trailing dots are tidied, repeats dropped.
 */
export function parseTargets(text: string, domains: Zone[], from: string): { zones: Zone[]; missing: string[]; hasSource: boolean } {
  const byName = new Map(domains.map((d) => [d.name.toLowerCase(), d]));
  const source = from.trim().toLowerCase();
  const seen = new Set<string>();
  const zones: Zone[] = [];
  const missing: string[] = [];
  let hasSource = false;
  for (const raw of text.split(/[\s,;]+/)) {
    const name = raw.toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/\.+$/, "");
    if (!name || seen.has(name)) continue;
    seen.add(name);
    if (name === source) { hasSource = true; continue; }
    const z = byName.get(name);
    if (z) zones.push({ id: z.id, name: z.name });
    else missing.push(name);
  }
  return { zones, missing, hasSource };
}
