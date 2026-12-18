import { norm, type Change, type DnsRecord, type Skip, type Zone } from "./dns";

export type DmarcPolicy = "none" | "quarantine" | "reject";
export type DmarcOptions = {
  policy: DmarcPolicy;
  /** "" means the same as the main policy (the tag is left out). */
  subdomainPolicy: DmarcPolicy | "";
  pct: number;
  /** Aggregate report addresses, comma separated; {domain} is replaced by each domain. */
  rua: string;
  /** Failure report addresses, comma separated. */
  ruf: string;
  adkim: "r" | "s";
  aspf: "r" | "s";
  /** When replacing, keep the existing record's report addresses (e.g. Cloudflare DMARC Management) and add the new ones. */
  keepReports?: boolean;
};

/** The value of one tag (e.g. rua) in a DMARC record, or "". */
const tag = (record: string, name: string) => record.split(";").map((t) => t.trim()).find((t) => t.toLowerCase().startsWith(`${name}=`))?.slice(name.length + 1).trim() ?? "";
const union = (a: string, b: string) => [...new Set([...a.split(","), ...b.split(",")].map((x) => x.trim()).filter(Boolean))].join(",");

const mailto = (list: string, domain: string) =>
  list.split(",").map((a) => a.trim()).filter(Boolean).map((a) => (/^mailto:/i.test(a) ? a : `mailto:${a}`).replaceAll("{domain}", domain)).join(",");

export function dmarcValue(o: DmarcOptions, domain: string): string {
  const tags = [`v=DMARC1`, `p=${o.policy}`];
  if (o.subdomainPolicy) tags.push(`sp=${o.subdomainPolicy}`);
  if (o.pct !== 100) tags.push(`pct=${o.pct}`);
  const rua = mailto(o.rua, domain);
  if (rua) tags.push(`rua=${rua}`);
  const ruf = mailto(o.ruf, domain);
  if (ruf) tags.push(`ruf=${ruf}`);
  if (o.adkim === "s") tags.push("adkim=s");
  if (o.aspf === "s") tags.push("aspf=s");
  return tags.join("; ");
}

const isDmarc = (r: DnsRecord) => r.type === "TXT" && /^v=DMARC1\b/i.test(norm("TXT", r.content));

/** One DMARC TXT record per domain at _dmarc.<domain>: create, replace (removing extras) or skip. */
export function planDmarc(o: DmarcOptions, zones: Zone[], records: DnsRecord[], existing: "replace" | "skip"): { changes: Change[]; skipped: Skip[] } {
  const changes: Change[] = [];
  const skipped: Skip[] = [];
  for (const z of zones) {
    const name = `_dmarc.${z.name}`;
    const found = records.filter((r) => r.zoneId === z.id && r.name.toLowerCase() === name && isDmarc(r));
    let value = dmarcValue(o, z.name);
    if (found.length === 0) {
      changes.push({ kind: "create", zoneId: z.id, domain: z.name, record: { type: "TXT", name, content: value, ttl: 1, proxied: false } });
      continue;
    }
    if (o.keepReports) {
      const old = norm("TXT", found[0]!.content);
      value = dmarcValue({ ...o, rua: union(tag(old, "rua"), mailto(o.rua, z.name)), ruf: union(tag(old, "ruf"), mailto(o.ruf, z.name)) }, z.name);
    }
    if (found.length === 1 && norm("TXT", found[0]!.content) === value) {
      skipped.push({ domain: z.name, label: `TXT ${name}`, reason: "already set" });
      continue;
    }
    if (existing === "skip") {
      skipped.push({ domain: z.name, label: `TXT ${name}`, reason: `has a DMARC record: ${norm("TXT", found[0]!.content)}` });
      continue;
    }
    changes.push({ kind: "update", zoneId: z.id, domain: z.name, recordId: found[0]!.id, before: found[0]!, patch: { content: value } });
    for (const r of found.slice(1)) changes.push({ kind: "delete", zoneId: z.id, domain: z.name, record: r });
  }
  return { changes, skipped };
}
