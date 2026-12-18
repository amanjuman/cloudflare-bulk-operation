import { ApiError, apiFetch } from "./api";
import type { Credentials } from "./credentials";
import { withRetry } from "./runner";

export const RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "NS", "SRV", "CAA"] as const;
const PROXIABLE = new Set(["A", "AAAA", "CNAME"]);

export type DnsRecord = {
  id: string;
  zoneId: string;
  domain: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  priority: number | "";
  proxied: boolean;
  proxiable: boolean;
};
export type RecordInput = { type: string; name: string; content: string; ttl: number; priority?: number; proxied: boolean };
export type Change =
  | { kind: "create"; zoneId: string; domain: string; record: RecordInput }
  | { kind: "update"; zoneId: string; domain: string; recordId: string; before: DnsRecord; patch: Partial<RecordInput> }
  | { kind: "delete"; zoneId: string; domain: string; record: DnsRecord };
export type Skip = { domain: string; label: string; reason: string };
export type Policy = "replace" | "alongside" | "skip";
export type Zone = { id: string; name: string };

/** Replace for the usual repointing job, Add alongside where several records per name are normal. */
export const DEFAULT_POLICY: Record<string, Policy> = {
  A: "replace", AAAA: "replace", CNAME: "replace", TXT: "alongside", MX: "alongside", NS: "alongside", SRV: "alongside", CAA: "alongside",
};

export function fqdn(name: string, domain: string): string {
  const n = name.trim().toLowerCase().replace(/\.$/, "");
  if (n === "" || n === "@") return domain;
  return n === domain || n.endsWith(`.${domain}`) ? n : `${n}.${domain}`;
}

/** Content as Cloudflare compares it: TXT without surrounding quotes, host names without case or a final dot. */
export function norm(type: string, content: string): string {
  const c = content.trim();
  if (type === "TXT") return c.replace(/^"(.*)"$/s, "$1");
  if (type === "CNAME" || type === "MX" || type === "NS") return c.toLowerCase().replace(/\.$/, "");
  return c.toLowerCase();
}
const sameName = (a: string, b: string) => a.toLowerCase().replace(/\.$/, "") === b.toLowerCase().replace(/\.$/, "");
const identical = (r: DnsRecord, i: RecordInput) =>
  r.type === i.type && sameName(r.name, i.name) && norm(r.type, r.content) === norm(i.type, i.content) &&
  (i.type !== "MX" || i.priority === undefined || r.priority === i.priority);
const label = (i: { type: string; name: string; content: string }) => `${i.type} ${i.name} ${i.content}`;

function finish(i: RecordInput): RecordInput {
  const out: RecordInput = { type: i.type, name: i.name, content: i.content, ttl: i.ttl, proxied: PROXIABLE.has(i.type) && i.proxied };
  if (i.priority !== undefined && (i.type === "MX" || i.type === "SRV")) out.priority = i.priority;
  return out;
}
function patchFrom(i: RecordInput): Partial<RecordInput> {
  const p: Partial<RecordInput> = { content: i.content, ttl: i.ttl };
  if (PROXIABLE.has(i.type)) p.proxied = i.proxied;
  if (i.priority !== undefined && (i.type === "MX" || i.type === "SRV")) p.priority = i.priority;
  return p;
}

export function planAdd(
  rows: RecordInput[],
  domains: Zone[],
  records: DnsRecord[],
  opts: { atInName: boolean; atInContent: boolean; policy: Record<string, Policy> },
): { changes: Change[]; skipped: Skip[] } {
  const changes: Change[] = [];
  const skipped: Skip[] = [];
  for (const d of domains) {
    const mine = records.filter((r) => r.zoneId === d.id);
    for (const row of rows) {
      const name = fqdn(opts.atInName ? row.name.replaceAll("@", row.name.trim() === "@" ? "@" : d.name) : row.name, d.name);
      const i = finish({ ...row, name, content: opts.atInContent ? row.content.replaceAll("@", d.name) : row.content });
      const policy = opts.policy[i.type] ?? "alongside";
      const onName = mine.filter((r) => sameName(r.name, name));
      if (onName.some((r) => identical(r, i))) {
        skipped.push({ domain: d.name, label: label(i), reason: "already exists" });
        continue;
      }
      const conflicts = i.type === "CNAME" ? onName.filter((r) => r.type !== "CNAME") : onName.filter((r) => r.type === "CNAME");
      // Only address records are ever removed to make room for a CNAME: never mail, TXT, NS, SRV or CAA.
      const kept = conflicts.filter((r) => !["A", "AAAA", "CNAME"].includes(r.type));
      if (kept.length) {
        skipped.push({ domain: d.name, label: label(i), reason: `a CNAME cannot share its name with ${[...new Set(kept.map((r) => r.type))].join(", ")} records; remove them first if you mean it` });
        continue;
      }
      if (conflicts.length) {
        if (policy !== "replace") {
          skipped.push({ domain: d.name, label: label(i), reason: `conflict: a CNAME cannot share its name with other records (${conflicts.map((r) => r.type).join(", ")})` });
          continue;
        }
        for (const r of conflicts) changes.push({ kind: "delete", zoneId: d.id, domain: d.name, record: r });
        if (i.type !== "CNAME") {
          changes.push({ kind: "create", zoneId: d.id, domain: d.name, record: i });
          continue;
        }
      }
      const same = onName.filter((r) => r.type === i.type && !conflicts.includes(r));
      if (same.length === 0 || policy === "alongside") {
        changes.push({ kind: "create", zoneId: d.id, domain: d.name, record: i });
      } else if (policy === "skip") {
        skipped.push({ domain: d.name, label: label(i), reason: `a ${i.type} record with different content exists` });
      } else {
        changes.push({ kind: "update", zoneId: d.id, domain: d.name, recordId: same[0]!.id, before: same[0]!, patch: patchFrom(i) });
        for (const r of same.slice(1)) changes.push({ kind: "delete", zoneId: d.id, domain: d.name, record: r });
      }
    }
  }
  return { changes, skipped };
}

function glob(pattern: string): (v: string) => boolean {
  const p = pattern.trim();
  if (p === "" || p === "*") return () => true;
  const re = new RegExp(`^${p.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "s");
  return (v) => re.test(v.toLowerCase());
}

/**
 * Quick change with "only where a record matches": Delete removes the matches. Add replaces matching
 * records of the new record's own type, one per name (extra same-type matches on that name are
 * deleted); records are never renamed or changed to another type.
 */
export function planMatching(
  action: "add" | "delete",
  match: { type: string; name: string; content: string },
  record: RecordInput | null,
  domains: Zone[],
  records: DnsRecord[],
): Change[] {
  const out: Change[] = [];
  for (const d of domains) {
    const nameOk = match.name.trim() === "*" || match.name.trim() === "" ? () => true : glob(fqdn(match.name, d.name));
    const contentOk = glob(match.content);
    const hits = records.filter(
      (r) => r.zoneId === d.id && (match.type === "*" || match.type === "" || r.type === match.type) && nameOk(r.name) && contentOk(norm(r.type, r.content)),
    );
    if (action === "delete") {
      for (const r of hits) out.push({ kind: "delete", zoneId: d.id, domain: d.name, record: r });
    } else if (record) {
      const i = finish({ ...record, name: d.name });
      const patch: Partial<RecordInput> = { content: i.content, ttl: i.ttl };
      if (PROXIABLE.has(i.type)) patch.proxied = i.proxied;
      if (i.priority !== undefined) patch.priority = i.priority;
      const byName = new Map<string, DnsRecord[]>();
      for (const r of hits.filter((h) => h.type === i.type)) byName.set(r.name.toLowerCase(), [...(byName.get(r.name.toLowerCase()) ?? []), r]);
      for (const same of byName.values()) {
        out.push({ kind: "update", zoneId: d.id, domain: d.name, recordId: same[0]!.id, before: same[0]!, patch });
        for (const r of same.slice(1)) out.push({ kind: "delete", zoneId: d.id, domain: d.name, record: r });
      }
    }
  }
  return out;
}

export function planQuickTxt(values: string[], domains: Zone[], records: DnsRecord[]): Change[] {
  const out: Change[] = [];
  for (const v of values.map((x) => x.trim()).filter(Boolean)) {
    for (const d of domains) {
      const i = finish({ type: "TXT", name: d.name, content: v, ttl: 1, proxied: false });
      if (!records.some((r) => r.zoneId === d.id && identical(r, i))) out.push({ kind: "create", zoneId: d.id, domain: d.name, record: i });
    }
  }
  return out;
}

export function planEdit(selected: DnsRecord[], patch: Partial<Pick<RecordInput, "content" | "ttl" | "proxied" | "priority">>): Change[] {
  return selected.flatMap((r) => {
    const p: Partial<RecordInput> = { ...patch };
    if (!(PROXIABLE.has(r.type) && r.proxiable)) delete p.proxied;
    if (r.type !== "MX" && r.type !== "SRV") delete p.priority;
    return Object.keys(p).length ? [{ kind: "update" as const, zoneId: r.zoneId, domain: r.domain, recordId: r.id, before: r, patch: p }] : [];
  });
}

export function planFindReplace(records: DnsRecord[], find: string, replace: string): Change[] {
  if (!find) return [];
  return records
    .filter((r) => r.content.includes(find))
    .map((r) => ({ kind: "update" as const, zoneId: r.zoneId, domain: r.domain, recordId: r.id, before: r, patch: { content: r.content.split(find).join(replace) } }));
}

export function planDelete(records: DnsRecord[]): Change[] {
  return records.map((r) => ({ kind: "delete" as const, zoneId: r.zoneId, domain: r.domain, record: r }));
}

export function changeKey(c: Change): string {
  if (c.kind === "create") return `c:${c.zoneId}:${c.record.type}:${c.record.name}:${norm(c.record.type, c.record.content)}`;
  return `r:${c.kind === "update" ? c.recordId : c.record.id}`;
}

/** Adds staged changes: edits of one record merge, a delete replaces an edit, repeated creates count once. */
export function mergeChanges(existing: Change[], incoming: Change[]): Change[] {
  const list = [...existing];
  for (const c of incoming) {
    const k = changeKey(c);
    const at = list.findIndex((x) => changeKey(x) === k);
    if (at < 0) list.push(c);
    else if (c.kind === "update" && list[at]!.kind === "update") list[at] = { ...c, patch: { ...(list[at] as typeof c).patch, ...c.patch } };
    else if (c.kind === "delete") list[at] = c;
  }
  return list;
}

/** The Worker's record body; SRV and CAA go as Cloudflare's structured data. */
export function toApiBody(i: Partial<RecordInput>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (i.type !== undefined) out.type = i.type;
  if (i.name !== undefined) out.name = i.name;
  if (i.type === "SRV" && i.content !== undefined) {
    const [weight, port, ...target] = i.content.trim().split(/\s+/);
    out.data = { priority: i.priority ?? 0, weight: Number(weight), port: Number(port), target: target.join(" ") };
  } else if (i.type === "CAA" && i.content !== undefined) {
    const m = /^(\d+)\s+(\S+)\s+"?(.*?)"?$/.exec(i.content.trim());
    out.data = m ? { flags: Number(m[1]), tag: m[2], value: m[3] } : { value: i.content };
  } else if (i.content !== undefined) out.content = i.content;
  if (i.ttl !== undefined) out.ttl = i.ttl;
  if (i.proxied !== undefined && (i.type === undefined || PROXIABLE.has(i.type))) out.proxied = i.proxied;
  if (i.priority !== undefined && i.type !== "SRV") out.priority = i.priority;
  return out;
}

/** The body for updating `before` with `patch`. SRV fields travel together, so its unchanged parts come from the record. */
export function updateBody(before: DnsRecord, patch: Partial<RecordInput>): Record<string, unknown> {
  const { type: _t, name: _n, ...p } = patch;
  if (before.type === "SRV" && (p.content !== undefined || p.priority !== undefined)) {
    const priority = p.priority ?? (typeof before.priority === "number" ? before.priority : Number(before.priority) || 0);
    return toApiBody({ ...p, type: "SRV", content: p.content ?? before.content, priority });
  }
  return toApiBody({ ...p, type: before.type });
}

type ApiRecord = { id: string; type: string; name: string; content?: string; ttl?: number; priority?: number; proxied?: boolean; proxiable?: boolean };

async function zoneRecords(z: Zone, credentials?: Credentials): Promise<DnsRecord[]> {
  const out: DnsRecord[] = [];
  for (let page = 1; page <= 1000; page++) {
    const { result, resultInfo } = await withRetry(() => apiFetch<ApiRecord[]>("GET", `/api/zones/${z.id}/dns_records?page=${page}`, { credentials }));
    for (const r of result) {
      out.push({
        id: r.id, zoneId: z.id, domain: z.name, type: r.type, name: r.name, content: r.content ?? "", ttl: r.ttl ?? 1,
        priority: r.priority ?? "", proxied: r.proxied ?? false, proxiable: r.proxiable ?? false,
      });
    }
    const perPage = resultInfo?.per_page ?? 100;
    if (result.length === 0 || (resultInfo?.total_count !== undefined ? page * perPage >= resultInfo.total_count : result.length < perPage)) break;
  }
  return out;
}

export type LoadResult = { records: DnsRecord[]; failed: { domain: string; message: string }[]; cancelled: boolean };

/**
 * Loads records of many domains, a few at a time (well inside Cloudflare's 1,200 calls per 5 minutes).
 * A domain that fails is reported and skipped; the others still load. Results keep the domains' order.
 */
export async function loadRecords(
  zones: Zone[],
  opts: { credentials?: Credentials; concurrency?: number; onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<LoadResult> {
  const per: (DnsRecord[] | undefined)[] = new Array(zones.length);
  const failed: { domain: string; message: string; at: number }[] = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < zones.length && !opts.signal?.aborted) {
      const at = next++;
      const z = zones[at]!;
      try {
        per[at] = await zoneRecords(z, opts.credentials);
      } catch (err) {
        failed.push({ domain: z.name, message: err instanceof ApiError ? err.cloudflareMessage : String(err), at });
      }
      opts.onProgress?.(++done, zones.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 4, zones.length)) }, worker));
  return {
    records: per.flatMap((r) => r ?? []),
    failed: failed.sort((a, b) => a.at - b.at).map(({ domain, message }) => ({ domain, message })),
    cancelled: !!opts.signal?.aborted,
  };
}

/** All records of the zones, or an error if any zone could not be read. */
export async function listRecords(zones: Zone[], credentials?: Credentials): Promise<DnsRecord[]> {
  const r = await loadRecords(zones, { credentials });
  if (r.failed.length) throw new Error(`Could not read DNS records of ${r.failed.map((f) => `${f.domain} (${f.message})`).join(", ")}`);
  return r.records;
}

/** Reads CSV: strips a BOM, picks the separator (comma, semicolon or tab) from the first line, honours quotes. */
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, "");
  const first = t.split(/\r?\n/, 1)[0] ?? "";
  const sep = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0]!;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && t[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}

export const CSV_FIELDS = ["domain", "type", "name", "content", "ttl", "priority", "proxied"] as const;
export type CsvField = (typeof CSV_FIELDS)[number];
const SYNONYMS: Record<CsvField, string[]> = {
  domain: ["domain", "zone"],
  type: ["type"],
  name: ["name", "host"],
  content: ["content", "value", "data", "target", "address"],
  ttl: ["ttl"],
  priority: ["priority", "prio", "pref"],
  proxied: ["proxied", "proxy"],
};

export function guessMapping(header: string[]): Record<CsvField, number> {
  const h = header.map((x) => x.trim().toLowerCase());
  const used = new Set<number>();
  const out = {} as Record<CsvField, number>;
  for (const f of CSV_FIELDS) {
    const i = h.findIndex((x, idx) => !used.has(idx) && SYNONYMS[f].some((s) => x.includes(s)));
    out[f] = i;
    if (i >= 0) used.add(i);
  }
  return out;
}
