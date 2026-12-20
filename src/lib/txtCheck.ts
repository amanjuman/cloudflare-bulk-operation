import type { Change, DnsRecord } from "./dns";

/** One or more quoted strings, as Cloudflare now expects TXT content to be written. */
const QUOTED = /^"(?:[^"\\]|\\.)*"(?:\s+"(?:[^"\\]|\\.)*")*$/s;
/** A single string in a TXT record holds at most 255 characters; longer values are split. */
const CHUNK = 255;

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** The value a mail server reads: quoted parts joined together, escapes removed. */
export function txtValue(content: string): string {
  const c = content.trim();
  if (!QUOTED.test(c)) return c;
  return [...c.matchAll(/"((?:[^"\\]|\\.)*)"/gs)].map((m) => m[1]!.replace(/\\(.)/gs, "$1")).join("");
}

/** Content written the way Cloudflare expects: in quotes, split into parts of at most 255 characters. */
export function quoteTxt(content: string): string {
  const c = content.trim();
  if (QUOTED.test(c)) return c;
  const parts: string[] = [];
  for (let i = 0; i < c.length; i += CHUNK) parts.push(`"${esc(c.slice(i, i + CHUNK))}"`);
  return parts.length ? parts.join(" ") : '""';
}

const isSpf = (v: string) => /^v=spf1(\s|$)/i.test(v);
const isDmarc = (v: string) => /^v=DMARC1\s*(;|$)/i.test(v);
const ALL = /^[+\-~?]?all$/i;
const SOFTNESS = ["-all", "~all", "?all", "+all"];
const normAll = (t: string) => (/^all$/i.test(t) ? "+all" : t.toLowerCase());

/** Joins several SPF records into one: every mechanism once, in order, ending with the softest `all`. */
export function mergeSpf(values: string[]): { value: string | null; warnings: string[] } {
  const terms = values.map((v) => v.trim().split(/\s+/).slice(1));
  if (terms.flat().some((t) => /^redirect=/i.test(t))) return { value: null, warnings: ["One of the records uses redirect=, so they cannot be merged automatically."] };
  const seen = new Set<string>();
  const mechs: string[] = [];
  for (const t of terms.flat()) {
    if (ALL.test(t) || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    mechs.push(t);
  }
  const alls = [...new Set(terms.flat().filter((t) => ALL.test(t)).map(normAll))];
  const all = alls.sort((a, b) => SOFTNESS.indexOf(b) - SOFTNESS.indexOf(a))[0];
  const warnings = alls.length > 1 ? [`The records ended differently (${alls.join(", ")}); the merged one uses ${all}, so no mail that passed before fails now.`] : [];
  return { value: ["v=spf1", ...mechs, ...(all ? [all] : [])].join(" "), warnings };
}

export type TxtFinding = {
  key: string;
  kind: "quote" | "spf-merge" | "spf-multiple" | "dmarc-multiple" | "duplicate" | "spf-plus-all" | "spf-no-all" | "spf-ptr" | "spf-lookups" | "dmarc-misplaced";
  domain: string;
  name: string;
  title: string;
  detail: string;
  /** False for advice: nothing is changed automatically. */
  fixable: boolean;
  changes: Change[];
};

const update = (r: DnsRecord, content: string): Change => ({ kind: "update", zoneId: r.zoneId, domain: r.domain, recordId: r.id, before: r, patch: { content } });
const remove = (r: DnsRecord): Change => ({ kind: "delete", zoneId: r.zoneId, domain: r.domain, record: r });
const LOOKUP = /^[+\-~?]?(include:|a$|a:|a\/|mx$|mx:|mx\/|ptr|exists:)|^redirect=/i;

function spfAdvice(r: DnsRecord, value: string): TxtFinding[] {
  const terms = value.split(/\s+/).slice(1);
  const base = { domain: r.domain, name: r.name, fixable: false, changes: [] as Change[] };
  const out: TxtFinding[] = [];
  if (terms.some((t) => normAll(t) === "+all"))
    out.push({ ...base, key: `${r.id}:plus`, kind: "spf-plus-all", title: "SPF allows anyone to send as this domain", detail: "It ends in +all. Use ~all or -all." });
  else if (!terms.some((t) => ALL.test(t) || /^redirect=/i.test(t)))
    out.push({ ...base, key: `${r.id}:noall`, kind: "spf-no-all", title: "SPF has no ending rule", detail: "Without ~all or -all at the end, mail from other servers is not marked. Add ~all." });
  if (terms.some((t) => /^[+\-~?]?ptr/i.test(t)))
    out.push({ ...base, key: `${r.id}:ptr`, kind: "spf-ptr", title: "SPF uses ptr", detail: "ptr is deprecated and slow; many receivers ignore it. Replace it with ip4:/ip6: or include:." });
  const lookups = terms.filter((t) => LOOKUP.test(t)).length;
  if (lookups > 10)
    out.push({ ...base, key: `${r.id}:lookups`, kind: "spf-lookups", title: `SPF needs at least ${lookups} DNS lookups`, detail: "The limit is 10; above it receivers treat SPF as failed. Remove unused include: entries or use a flattening service." });
  return out;
}

/** Finds TXT problems: unquoted values, several SPF or DMARC records on one name, duplicates, risky SPF, misplaced DMARC. */
export function checkTxt(records: DnsRecord[]): TxtFinding[] {
  const groups = new Map<string, DnsRecord[]>();
  for (const r of records.filter((x) => x.type === "TXT")) {
    const k = `${r.zoneId} ${r.name.toLowerCase()}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out: TxtFinding[] = [];
  for (const list of groups.values()) {
    const handled = new Set<string>();
    const name = list[0]!.name;
    const domain = list[0]!.domain;
    const value = (r: DnsRecord) => txtValue(r.content);

    const spf = list.filter((r) => isSpf(value(r)));
    let spfValue: { record: DnsRecord; value: string } | null = spf.length === 1 ? { record: spf[0]!, value: value(spf[0]!) } : null;
    if (spf.length > 1) {
      spf.forEach((r) => handled.add(r.id));
      const m = mergeSpf(spf.map(value));
      if (m.value === null) {
        out.push({ key: `${spf[0]!.id}:spfmulti`, kind: "spf-multiple", domain, name, fixable: false, changes: [],
          title: `${spf.length} SPF records`, detail: `Only one is allowed; with more, SPF fails. ${m.warnings.join(" ")} Combine them by hand.` });
      } else {
        out.push({ key: `${spf[0]!.id}:spfmerge`, kind: "spf-merge", domain, name, fixable: true,
          title: `${spf.length} SPF records merged into one`, detail: [`Only one is allowed; with more, SPF fails. New value: ${m.value}`, ...m.warnings].join(" "),
          changes: [update(spf[0]!, quoteTxt(m.value)), ...spf.slice(1).map(remove)] });
        spfValue = { record: spf[0]!, value: m.value };
      }
    }

    const dmarc = list.filter((r) => isDmarc(value(r)));
    if (dmarc.length > 1 && name.toLowerCase().startsWith("_dmarc.")) {
      dmarc.forEach((r) => handled.add(r.id));
      const keep = dmarc.reduce((a, b) => (value(b).length > value(a).length ? b : a));
      const changes = [...(QUOTED.test(keep.content.trim()) ? [] : [update(keep, quoteTxt(keep.content))]), ...dmarc.filter((r) => r !== keep).map(remove)];
      out.push({ key: `${keep.id}:dmarcmulti`, kind: "dmarc-multiple", domain, name, fixable: true, changes,
        title: `${dmarc.length} DMARC records: keeping one`, detail: `With more than one, receivers ignore DMARC. Keeping the most complete: ${value(keep)}` });
    }

    const byValue = new Map<string, DnsRecord[]>();
    for (const r of list.filter((x) => !handled.has(x.id))) byValue.set(value(r), [...(byValue.get(value(r)) ?? []), r]);
    for (const same of byValue.values()) {
      if (same.length < 2) continue;
      const keep = same.find((r) => QUOTED.test(r.content.trim())) ?? same[0]!;
      const extra = same.filter((r) => r !== keep);
      extra.forEach((r) => handled.add(r.id));
      out.push({ key: `${keep.id}:dup`, kind: "duplicate", domain, name, fixable: true, changes: extra.map(remove),
        title: `${extra.length + 1} identical TXT records`, detail: `Keeping one: ${value(keep)}` });
    }

    for (const r of list.filter((x) => !handled.has(x.id) && !QUOTED.test(x.content.trim()))) {
      const q = quoteTxt(r.content);
      out.push({ key: `${r.id}:quote`, kind: "quote", domain, name, fixable: true, changes: [update(r, q)],
        title: q.includes('" "') ? "Not in quotes, and longer than 255 characters" : "Not in quotes",
        detail: q.includes('" "') ? "Quoted and split into parts of 255 characters, as Cloudflare expects." : "Cloudflare now expects TXT values in quotes." });
    }

    if (spfValue) out.push(...spfAdvice(spfValue.record, spfValue.value));
    for (const r of list.filter((x) => isDmarc(value(x)) && !x.name.toLowerCase().startsWith("_dmarc.")))
      out.push({ key: `${r.id}:dmarcplace`, kind: "dmarc-misplaced", domain, name, fixable: false, changes: [],
        title: "DMARC record in the wrong place", detail: `Receivers only look for DMARC at _dmarc.${r.name}. Add it there (the DMARC page can do it), then delete this one.` });
  }
  return out;
}
