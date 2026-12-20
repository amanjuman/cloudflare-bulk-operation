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
  // The user's own ending rule is kept. Only when records disagree is one chosen: the softest, so no
  // mail that passed before fails now (~all over -all), and never +all while another rule exists.
  const alls = [...new Set(terms.flat().filter((t) => ALL.test(t)).map(normAll))];
  const usable = alls.filter((a) => a !== "+all");
  const all = (usable.length ? usable : alls).sort((a, b) => SOFTNESS.indexOf(b) - SOFTNESS.indexOf(a))[0];
  const warnings = alls.length > 1
    ? [`The records ended differently (${alls.join(", ")}); the merged one uses ${all}${alls.includes("+all") && all !== "+all" ? ", not +all, which would let anyone send as this domain" : ", so no mail that passed before fails now"}.`]
    : [];
  return { value: ["v=spf1", ...mechs, ...(all ? [all] : [])].join(" "), warnings };
}

export type TxtFinding = {
  key: string;
  kind:
    | "quote" | "spf-merge" | "spf-multiple" | "dmarc-multiple" | "duplicate" | "spf-plus-all" | "spf-ptr" | "spf-lookups" | "dmarc-misplaced"
    | "no-dmarc" | "no-dkim" | "spf-broken" | "mx-missing-host" | "spf-neutral" | "spf-dmarc-mismatch";
  domain: string;
  name: string;
  title: string;
  detail: string;
  /** False for advice: nothing is changed automatically. */
  fixable: boolean;
  /** A suggestion: offered, but unticked until the user chooses it. */
  defaultOff?: true;
  changes: Change[];
};

const update = (r: DnsRecord, content: string): Change => ({ kind: "update", zoneId: r.zoneId, domain: r.domain, recordId: r.id, before: r, patch: { content } });
const remove = (r: DnsRecord): Change => ({ kind: "delete", zoneId: r.zoneId, domain: r.domain, record: r });
const LOOKUP = /^[+\-~?]?(include:|a$|a:|a\/|mx$|mx:|mx\/|ptr|exists:)|^redirect=/i;

/** The DMARC policy that applies to a name: its own _dmarc record, else the main domain's sp= (or p=). */
function dmarcPolicy(name: string, domain: string, txt: DnsRecord[]): string | null {
  const tags = (n: string) => {
    const r = txt.find((x) => x.name.toLowerCase() === n && isDmarc(txtValue(x.content)));
    return r ? new Map(txtValue(r.content).split(";").map((t) => t.trim().split("=").map((v) => v.trim().toLowerCase()) as [string, string])) : null;
  };
  const own = tags(`_dmarc.${name.toLowerCase()}`);
  if (own) return own.get("p") ?? null;
  if (name.toLowerCase() === domain.toLowerCase()) return null;
  const org = tags(`_dmarc.${domain.toLowerCase()}`);
  return org ? org.get("sp") ?? org.get("p") ?? null : null;
}

function spfAdvice(r: DnsRecord, value: string, policy: string | null): TxtFinding[] {
  const terms = value.split(/\s+/).slice(1);
  const base = { domain: r.domain, name: r.name, fixable: false, changes: [] as Change[] };
  const out: TxtFinding[] = [];
  const toSoft = (from: string) => [update(r, quoteTxt(["v=spf1", ...terms.map((t) => (normAll(t) === from ? "~all" : t))].join(" ")))];
  const ending = terms.map(normAll).find((t) => ALL.test(t));
  if (ending === "+all")
    out.push({ ...base, key: `${r.id}:plus`, kind: "spf-plus-all", fixable: true, defaultOff: true, changes: toSoft("+all"),
      title: "SPF allows anyone to send as this domain", detail: "It ends in +all. Suggested: ~all, which marks mail from other servers. Tick to apply." });
  if (ending === "?all")
    out.push({ ...base, key: `${r.id}:neutral`, kind: "spf-neutral", fixable: true, defaultOff: true, changes: toSoft("?all"),
      title: "SPF gives no protection", detail: "It ends in ?all (neutral), so forged mail is not marked. Suggested: ~all. Tick to apply." });
  if (ending === "-all" && policy !== "quarantine" && policy !== "reject")
    out.push({ ...base, key: `${r.id}:mismatch`, kind: "spf-dmarc-mismatch", fixable: true, defaultOff: true, changes: toSoft("-all"),
      title: "SPF is strict but DMARC is not",
      detail: `SPF ends in -all, but ${policy ? `DMARC is p=${policy}` : "there is no DMARC record for it"}. -all fits a DMARC policy of quarantine or reject. Either raise the DMARC policy (DMARC page), or tick to use ~all.` });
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
  const allTxt = records.filter((x) => x.type === "TXT");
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

    if (spfValue) out.push(...spfAdvice(spfValue.record, spfValue.value, dmarcPolicy(name, domain, allTxt)));
    for (const r of list.filter((x) => isDmarc(value(x)) && !x.name.toLowerCase().startsWith("_dmarc.")))
      out.push({ key: `${r.id}:dmarcplace`, kind: "dmarc-misplaced", domain, name, fixable: false, changes: [],
        title: "DMARC record in the wrong place", detail: `Receivers only look for DMARC at _dmarc.${r.name}. Add it there (the DMARC page can do it), then delete this one.` });
  }
  return out;
}

const apex = (r: DnsRecord) => r.name.toLowerCase().replace(/\.$/, "") === r.domain.toLowerCase();

/** Domains that send or receive mail (an MX, or an SPF other than "send nothing") without DMARC or DKIM. */
export function checkMail(records: DnsRecord[]): TxtFinding[] {
  const zones = new Map<string, DnsRecord[]>();
  for (const r of records) zones.set(r.zoneId, [...(zones.get(r.zoneId) ?? []), r]);
  const out: TxtFinding[] = [];
  for (const list of zones.values()) {
    const domain = list[0]!.domain;
    const spf = list.filter((r) => r.type === "TXT" && apex(r) && isSpf(txtValue(r.content)));
    const nullSpf = spf.length > 0 && spf.every((r) => /^v=spf1\s+-all$/i.test(txtValue(r.content).trim()));
    const mx = list.some((r) => r.type === "MX" && apex(r) && r.content.trim() !== ".");
    if (!mx && (spf.length === 0 || nullSpf)) continue;
    const base = { domain, name: domain, fixable: false, changes: [] as Change[] };
    if (!list.some((r) => r.type === "TXT" && r.name.toLowerCase() === `_dmarc.${domain}` && isDmarc(txtValue(r.content))))
      out.push({ ...base, key: `${list[0]!.zoneId}:nodmarc`, kind: "no-dmarc", title: "No DMARC record",
        detail: "This domain handles mail but has no DMARC record, so receivers have no policy for forged mail. The DMARC page can add one." });
    if (!list.some((r) => (r.type === "TXT" || r.type === "CNAME") && r.name.toLowerCase().endsWith(`._domainkey.${domain}`)))
      out.push({ ...base, key: `${list[0]!.zoneId}:nodkim`, kind: "no-dkim", title: "No DKIM record",
        detail: "No record under _domainkey was found. Turn on DKIM with your mail provider and add the record it gives." });
  }
  return out;
}

export type Resolve = (name: string, type: "TXT" | "MX" | "A" | "AAAA") => Promise<{ status: number; answers: string[] }>;

/** Lookups an SPF value costs, following include: and redirect= (a name already being followed counts but is not followed again). */
async function countLookups(value: string, resolve: Resolve, path: string[], broken: string[]): Promise<number> {
  let n = 0;
  for (const t of value.split(/\s+/).slice(1)) {
    const m = /^[+\-~?]?include:(.+)$/i.exec(t) ?? /^redirect=(.+)$/i.exec(t);
    if (m) {
      n++;
      const host = m[1]!.toLowerCase().replace(/\.$/, "");
      if (path.includes(host) || path.length > 10) continue;
      const answers = (await resolve(host, "TXT")).answers.map(txtValue).filter(isSpf);
      if (answers.length === 0) broken.push(t);
      else n += await countLookups(answers[0]!, resolve, [...path, host], broken);
    } else if (LOOKUP.test(t)) n++;
  }
  return n;
}

/** Checks that need live DNS: exact SPF lookup counts and broken includes, and MX hosts that do not exist. */
export async function checkRemote(records: DnsRecord[], resolve: Resolve, onProgress?: (done: number, total: number) => void): Promise<TxtFinding[]> {
  const cache = new Map<string, ReturnType<Resolve>>();
  const cached: Resolve = (name, type) => {
    const k = `${type} ${name}`;
    if (!cache.has(k)) cache.set(k, resolve(name, type).catch(() => ({ status: -1, answers: [] })));
    return cache.get(k)!;
  };
  const groups = new Map<string, DnsRecord[]>();
  for (const r of records.filter((x) => x.type === "TXT" && isSpf(txtValue(x.content)))) {
    const k = `${r.zoneId} ${r.name.toLowerCase()}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const mxs = records.filter((r) => r.type === "MX" && r.content.trim() !== "." && r.content.trim() !== "");
  const total = groups.size + mxs.length;
  let done = 0;
  const out: TxtFinding[] = [];
  for (const list of groups.values()) {
    const r = list[0]!;
    const value = list.length > 1 ? mergeSpf(list.map((x) => txtValue(x.content))).value : txtValue(r.content);
    if (value) {
      const broken: string[] = [];
      const n = await countLookups(value, cached, [r.name.toLowerCase()], broken);
      const base = { domain: r.domain, name: r.name, fixable: false, changes: [] as Change[] };
      if (n > 10)
        out.push({ ...base, key: `${r.id}:lookups`, kind: "spf-lookups", title: `SPF needs ${n} DNS lookups`,
          detail: "Counted through every include:. The limit is 10; above it receivers treat SPF as failed. Remove unused include: entries or use a flattening service." });
      if (broken.length)
        out.push({ ...base, key: `${r.id}:broken`, kind: "spf-broken", title: "SPF includes a name without SPF",
          detail: `${broken.join(", ")} has no SPF record (removed or misspelled), which can make SPF fail. Remove it or fix the name.` });
    }
    onProgress?.(++done, total);
  }
  for (const r of mxs) {
    const host = r.content.trim().toLowerCase().replace(/\.$/, "");
    const [a, aaaa] = await Promise.all([cached(host, "A"), cached(host, "AAAA")]);
    if (a.status >= 0 && aaaa.status >= 0 && a.answers.length === 0 && aaaa.answers.length === 0)
      out.push({ key: `${r.id}:mxhost`, kind: "mx-missing-host", domain: r.domain, name: r.name, fixable: false, changes: [],
        title: "Mail server does not exist", detail: `The MX record points to ${host}, which has no address. Mail sent to this domain may bounce. Fix or delete the record.` });
    onProgress?.(++done, total);
  }
  return out;
}
