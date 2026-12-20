import { describe, expect, it } from "vitest";
import type { DnsRecord } from "./dns";
import { checkMail, checkRemote, checkTxt, mergeSpf, quoteTxt, txtValue, type Resolve } from "./txtCheck";

let n = 0;
const txt = (name: string, content: string, domain = "a.com"): DnsRecord => ({
  id: `r${++n}`, zoneId: "za", domain, type: "TXT", name, content, ttl: 1, priority: "", proxied: false, proxiable: false,
});
const kinds = (r: DnsRecord[]) => checkTxt(r).map((f) => f.kind);

describe("quoting", () => {
  it("wraps plain values in quotes, escaping quotes and backslashes, and leaves quoted ones alone", () => {
    expect(quoteTxt("v=spf1 -all")).toBe('"v=spf1 -all"');
    expect(quoteTxt('say "hi" \\ ok')).toBe('"say \\"hi\\" \\\\ ok"');
    expect(quoteTxt('"v=spf1 -all"')).toBe('"v=spf1 -all"');
    expect(quoteTxt('"part one" "part two"')).toBe('"part one" "part two"');
  });

  it("splits values longer than 255 characters into quoted parts", () => {
    const key = "v=DKIM1; k=rsa; p=" + "A".repeat(400);
    const q = quoteTxt(key);
    const parts = [...q.matchAll(/"([^"]*)"/g)].map((m) => m[1]!);
    expect(parts.map((p) => p.length)).toEqual([255, key.length - 255]);
    expect(txtValue(q)).toBe(key);
  });

  it("reads the real value of quoted, split and plain records", () => {
    expect(txtValue('"abc" "def"')).toBe("abcdef");
    expect(txtValue('"a \\"b\\""')).toBe('a "b"');
    expect(txtValue("plain text")).toBe("plain text");
  });
});

describe("mergeSpf", () => {
  it("combines the mechanisms once each and keeps the softest all", () => {
    expect(mergeSpf(["v=spf1 include:_spf.google.com -all", "v=spf1 include:spf.protection.outlook.com include:_spf.google.com ~all"]))
      .toEqual({ value: "v=spf1 include:_spf.google.com include:spf.protection.outlook.com ~all", warnings: [expect.stringMatching(/ended differently.*~all/)] });
  });

  it("never picks +all when another record has its own rule, and says so", () => {
    const m = mergeSpf(["v=spf1 a +all", "v=spf1 mx -all"]);
    expect(m.value).toBe("v=spf1 a mx -all");
    expect(m.warnings.join(" ")).toMatch(/\+all/);
    expect(mergeSpf(["v=spf1 a ?all", "v=spf1 mx ?all"]).value).toBe("v=spf1 a mx ?all");
  });

  it("refuses to merge records that use redirect=", () => {
    expect(mergeSpf(["v=spf1 redirect=_spf.example.net", "v=spf1 a -all"]).value).toBeNull();
  });
});

describe("checkTxt", () => {
  it("offers to quote plain TXT records", () => {
    const r = txt("a.com", "google-site-verification=abc");
    const [f] = checkTxt([r]);
    expect(f).toMatchObject({ kind: "quote", fixable: true });
    expect(f!.changes).toEqual([expect.objectContaining({ kind: "update", recordId: r.id, patch: expect.objectContaining({ content: '"google-site-verification=abc"' }) })]);
    expect(checkTxt([txt("a.com", '"already"')])).toEqual([]);
  });

  it("merges several SPF records on one name into one, quoted, deleting the rest", () => {
    const a = txt("a.com", '"v=spf1 include:_spf.google.com ~all"');
    const b = txt("a.com", "v=spf1 include:mailgun.org ~all");
    const f = checkTxt([a, b]);
    expect(f.map((x) => x.kind)).toEqual(["spf-merge"]);
    expect(f[0]!.changes).toEqual([
      expect.objectContaining({ kind: "update", recordId: a.id, patch: expect.objectContaining({ content: '"v=spf1 include:_spf.google.com include:mailgun.org ~all"' }) }),
      expect.objectContaining({ kind: "delete", record: b }),
    ]);
  });

  it("keeps one DMARC record when there are several, and removes exact duplicates", () => {
    const d1 = txt("_dmarc.a.com", '"v=DMARC1; p=none"');
    const d2 = txt("_dmarc.a.com", '"v=DMARC1; p=reject; rua=mailto:r@a.com"');
    const f = checkTxt([d1, d2]);
    expect(f[0]).toMatchObject({ kind: "dmarc-multiple" });
    expect(f[0]!.changes).toEqual([expect.objectContaining({ kind: "delete", record: d1 })]);
    const x1 = txt("a.com", '"hello"'), x2 = txt("a.com", "hello");
    const dup = checkTxt([x1, x2]);
    expect(dup.map((x) => x.kind)).toEqual(["duplicate"]);
    expect(dup[0]!.changes).toEqual([expect.objectContaining({ kind: "delete", record: x2 })]);
  });

  it("respects the user's own ending rule, and offers +all → ~all as an unticked suggestion", () => {
    expect(kinds([txt("a.com", '"v=spf1 include:x.com"')])).toEqual([]);
    expect(kinds([txt("a.com", '"v=spf1 include:x.com ~all"')])).toEqual([]);
    const r = txt("a.com", '"v=spf1 include:x.com +all"');
    const [f] = checkTxt([r]);
    expect(f).toMatchObject({ kind: "spf-plus-all", fixable: true, defaultOff: true });
    expect(f!.changes).toEqual([expect.objectContaining({ kind: "update", recordId: r.id, patch: expect.objectContaining({ content: '"v=spf1 include:x.com ~all"' }) })]);
  });

  it("warns about ?all, with ~all as an unticked suggestion", () => {
    const r = txt("a.com", '"v=spf1 mx ?all"');
    const [f] = checkTxt([r]);
    expect(f).toMatchObject({ kind: "spf-neutral", fixable: true, defaultOff: true });
    expect(f!.changes[0]).toMatchObject({ patch: { content: '"v=spf1 mx ~all"' } });
  });

  it("accepts -all when DMARC enforces (quarantine or reject), and warns when DMARC is missing or p=none", () => {
    const spf = (name = "a.com") => txt(name, '"v=spf1 mx -all"');
    expect(kinds([spf(), txt("_dmarc.a.com", '"v=DMARC1; p=reject"')])).toEqual([]);
    expect(kinds([spf(), txt("_dmarc.a.com", '"v=DMARC1; p=quarantine; rua=mailto:x@a.com"')])).toEqual([]);
    const none = checkTxt([spf(), txt("_dmarc.a.com", '"v=DMARC1; p=none"')]);
    expect(none.map((f) => f.kind)).toEqual(["spf-dmarc-mismatch"]);
    expect(none[0]).toMatchObject({ fixable: true, defaultOff: true, detail: expect.stringMatching(/p=none/) });
    expect(kinds([spf()])).toEqual(["spf-dmarc-mismatch"]);
    // A subdomain without its own DMARC follows the main domain's sp= (or p=).
    expect(kinds([spf("mail.a.com"), txt("_dmarc.a.com", '"v=DMARC1; p=reject; sp=none"')])).toEqual(["spf-dmarc-mismatch"]);
    expect(kinds([spf("mail.a.com"), txt("_dmarc.a.com", '"v=DMARC1; p=reject"')])).toEqual([]);
  });

  it("warns about ptr, too many lookups and misplaced DMARC without changing them", () => {
    expect(kinds([txt("a.com", '"v=spf1 ptr ~all"')])).toEqual(["spf-ptr"]);
    const many = '"v=spf1 ' + Array.from({ length: 11 }, (_, i) => `include:s${i}.com`).join(" ") + ' ~all"';
    expect(kinds([txt("a.com", many)])).toEqual(["spf-lookups"]);
    expect(kinds([txt("a.com", '"v=DMARC1; p=none"')])).toEqual(["dmarc-misplaced"]);
    for (const f of checkTxt([txt("a.com", '"v=spf1 ptr ~all"')])) expect(f.fixable).toBe(false);
  });
});

const rec = (type: string, name: string, content: string, domain = "a.com"): DnsRecord => ({ ...txt(name, content, domain), type });

describe("checkMail", () => {
  it("warns when a domain that handles mail has no DMARC or no DKIM record", () => {
    expect(checkMail([rec("MX", "a.com", "mx.a.com")]).map((f) => f.kind)).toEqual(["no-dmarc", "no-dkim"]);
    expect(checkMail([
      rec("TXT", "a.com", '"v=spf1 include:x.com ~all"'),
      rec("TXT", "_dmarc.a.com", '"v=DMARC1; p=none"'),
      rec("CNAME", "s1._domainkey.a.com", "s1.x.com"),
    ])).toEqual([]);
  });

  it("leaves alone domains that do not handle mail, including ones that say so with v=spf1 -all", () => {
    expect(checkMail([rec("A", "a.com", "192.0.2.1")])).toEqual([]);
    expect(checkMail([rec("TXT", "a.com", '"v=spf1 -all"')])).toEqual([]);
  });
});

describe("checkRemote", () => {
  const dns: Record<string, string[]> = {
    "TXT _spf.google.com": ['"v=spf1 include:_netblocks.google.com include:_netblocks2.google.com ~all"'],
    "TXT _netblocks.google.com": ['"v=spf1 ip4:1.2.3.0/24 ~all"'],
    "TXT _netblocks2.google.com": ['"v=spf1 ip4:5.6.7.0/24 include:_spf.google.com ~all"'],
    "A mx.a.com": ["192.0.2.1"],
  };
  const resolve: Resolve = async (name, type) => ({ status: 0, answers: dns[`${type} ${name}`] ?? [] });

  it("counts SPF lookups through nested includes (once per loop) and names includes that have no SPF", async () => {
    const spf = txt("a.com", '"v=spf1 include:_spf.google.com include:gone.example a mx -all"');
    const many = txt("b.com", '"v=spf1 ' + Array.from({ length: 4 }, () => "include:_spf.google.com").join(" ") + ' a mx ptr exists:x.com ip4:1.1.1.1 -all"', "b.com");
    const f = await checkRemote([spf, many], resolve);
    expect(f.find((x) => x.kind === "spf-broken")).toMatchObject({ domain: "a.com", detail: expect.stringMatching(/include:gone\.example/) });
    expect(f.find((x) => x.domain === "a.com" && x.kind === "spf-lookups")).toBeUndefined();
    expect(f.find((x) => x.domain === "b.com" && x.kind === "spf-lookups")).toMatchObject({ title: "SPF needs 20 DNS lookups" });
  });

  it("warns about MX records whose mail server does not exist", async () => {
    const f = await checkRemote([rec("MX", "a.com", "mx.a.com"), rec("MX", "a.com", "old-mx.a.com"), rec("MX", "a.com", ".")], resolve);
    expect(f.map((x) => [x.kind, x.detail.includes("old-mx.a.com")])).toEqual([["mx-missing-host", true]]);
  });
});
