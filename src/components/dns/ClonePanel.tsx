import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { cloneRows, DASHED, DOMAIN, parseTargets, stageClone, type CloneRow, type ClonePolicy } from "../../lib/cloneZone";
import type { Credentials } from "../../lib/credentials";
import { loadRecords, type Change, type DnsRecord, type Skip, type Zone } from "../../lib/dns";

type Override = Partial<Pick<CloneRow, "include" | "content">>;

/** Everything typed into the copy form, kept by the page so it survives a trip to the preview and back. */
export type CloneDraft = {
  from: string;
  to: string;
  pairs: string;
  policy: ClonePolicy;
  overrides: Record<string, Override>;
  /** Records fetched for domains the page had not loaded, by zone id. */
  cache: Record<string, DnsRecord[]>;
};
export const emptyDraft = (from = ""): CloneDraft => ({ from, to: "", pairs: "", policy: "usual", overrides: {}, cache: {} });

function parsePairs(text: string): [string, string][] {
  return text.split(/\r?\n/).flatMap((line) => {
    const m = /^(.*?)\s*(?:→|=>|->)\s*(.*)$/.exec(line.trim());
    return m && m[1] ? [[m[1], m[2] ?? ""] as [string, string]] : [];
  });
}
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/**
 * Copies one domain's records to any number of other domains, in one form: pick the domain to copy
 * from (its records load if needed), choose the records, paste the domains to copy to, review.
 * Records of the domains to copy to are fetched when Review is pressed, to spot what they already have.
 */
export function ClonePanel({ allZones, loaded, records, credentials, draft, onDraft, onlyIds, onStage, onClose }: {
  allZones: Zone[];
  loaded: Zone[];
  records: DnsRecord[];
  credentials: Credentials;
  draft: CloneDraft;
  onDraft: Dispatch<SetStateAction<CloneDraft>>;
  /** Records the person selected on the DNS page: only these start ticked. */
  onlyIds?: Set<string>;
  onStage: (changes: Change[], skipped: Skip[]) => void;
  onClose?: () => void;
}) {
  const set = (d: Partial<CloneDraft>) => onDraft((cur) => ({ ...cur, ...d }));
  const source = allZones.find((z) => z.name.toLowerCase() === draft.from.trim().toLowerCase().replace(/\.+$/, ""));
  const isLoaded = (id: string) => loaded.some((z) => z.id === id);
  const recordsOf = (id: string) => (isLoaded(id) ? records.filter((r) => r.zoneId === id) : draft.cache[id]);
  const sourceRecords = source ? recordsOf(source.id) : undefined;
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);

  // Load the records of the domain to copy from when it is not loaded yet.
  useEffect(() => {
    if (!source || sourceRecords) return;
    let gone = false;
    setLoadError("");
    loadRecords([source], { credentials }).then(
      (r) => {
        if (gone) return;
        if (r.failed.length) setLoadError(r.failed[0]!.message);
        else onDraft((d) => ({ ...d, cache: { ...d.cache, [source.id]: r.records } }));
      },
      (e) => !gone && setLoadError(String(e)),
    );
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.id, !!sourceRecords]);

  const base = source && sourceRecords ? cloneRows(sourceRecords, source.name, parsePairs(draft.pairs)) : [];
  const picked = onlyIds && base.some((r) => onlyIds.has(r.key));
  const rows = base.map((r) => ({ ...r, ...(picked && !onlyIds!.has(r.key) ? { include: false } : {}), ...draft.overrides[r.key] }));
  const count = rows.filter((r) => r.include).length;
  const targets = parseTargets(draft.to, allZones, source?.name ?? draft.from);
  const override = (key: string, o: Override) => set({ overrides: { ...draft.overrides, [key]: { ...draft.overrides[key], ...o } } });
  const seen = new Map<string, number>();
  const labelFor = (r: CloneRow) => {
    const l = `${r.type} ${r.name}`;
    const n = (seen.get(l) ?? 0) + 1;
    seen.set(l, n);
    return n === 1 ? l : `${l} (${n})`;
  };

  async function review() {
    const need = targets.zones.filter((z) => !recordsOf(z.id));
    let cache = draft.cache;
    const skipped: Skip[] = [];
    if (need.length) {
      setBusy({ done: 0, total: need.length });
      try {
        const r = await loadRecords(need, { credentials, onProgress: (done, total) => setBusy({ done, total }) });
        const got: Record<string, DnsRecord[]> = {};
        for (const z of need) if (!r.failed.some((f) => f.domain === z.name)) got[z.id] = r.records.filter((x) => x.zoneId === z.id);
        for (const f of r.failed) skipped.push({ domain: f.domain, label: "every record", reason: `could not read its current records (${f.message})` });
        cache = { ...cache, ...got };
        onDraft((d) => ({ ...d, cache: { ...d.cache, ...got } }));
      } finally {
        setBusy(null);
      }
    }
    const ready = targets.zones.filter((z) => (isLoaded(z.id) ? true : cache[z.id]));
    const all = [...records, ...ready.filter((z) => !isLoaded(z.id)).flatMap((z) => cache[z.id]!)];
    const s = stageClone(rows, ready, all, draft.policy);
    onStage(s.changes, [...skipped, ...s.skipped]);
  }

  return (
    <section className="panel clone" aria-label="Copy DNS to other domains">
      {onClose && <div className="row"><strong className="grow">Copy DNS to other domains</strong><button className="btn link" onClick={onClose}>Close</button></div>}

      <div className="step">
        <div className="stephead"><span className="num" aria-hidden="true">1</span><label htmlFor="copy-from">Copy from</label></div>
        <input id="copy-from" className="m" list="copy-from-domains" value={draft.from} placeholder="Type or choose a domain" autoComplete="off"
          onChange={(e) => set({ from: e.target.value, overrides: {} })} />
        <datalist id="copy-from-domains">{allZones.map((z) => <option key={z.id} value={z.name} />)}</datalist>
        {draft.from.trim() && !source && <p className="note warntext">{draft.from.trim()} is not in this Cloudflare account.</p>}
        {source && !sourceRecords && !loadError && <p className="note" role="status">Loading the records of {source.name}…</p>}
        {loadError && <div className="alert" role="alert">Could not load the records of {source?.name}: {loadError}</div>}
      </div>

      {source && sourceRecords && (<>
        <div className="step">
          <div className="stephead"><span className="num" aria-hidden="true">2</span><span>Records to copy ({count} of {rows.length} ticked)</span></div>
          <p className="note">
            <code>{DOMAIN}</code> becomes each new domain's name, and <code>{DASHED}</code> its dashed form as Microsoft 365 writes it
            (<code>{source.name.replaceAll(".", "-")}</code> here). Untick what you do not want; edit any value.
          </p>
          <div className="tablewrap">
            <table className="clonetable">
              <thead><tr><th>Copy</th><th>Type</th><th>Name</th><th>Value on the new domain</th><th>Note</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const l = labelFor(r);
                  return (
                    <tr key={r.key} className={r.include ? "" : "off"}>
                      <td><input type="checkbox" aria-label={`Copy ${l}`} checked={r.include} onChange={(e) => override(r.key, { include: e.target.checked })} /></td>
                      <td><span className={`badge t-${r.type.toLowerCase()}`}>{r.type}</span></td>
                      <td className="m">{r.name}</td>
                      <td><input aria-label={`Content ${l}`} className={`m${r.changed || r.content !== base.find((b) => b.key === r.key)?.content ? " edited" : ""}`} title={`Was: ${r.was}`} value={r.content} onChange={(e) => override(r.key, { content: e.target.value })} /></td>
                      <td className="note">{r.note}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <details className="clone-opts">
            <summary>More options</summary>
            <div className="row">
              <label className="grow">
                <span className="f">Also replace (one per line, <code>old → new</code>), e.g. a server IP or a tenant name</span>
                <textarea rows={2} value={draft.pairs} placeholder={"192.0.2.1 → 198.51.100.7"} onChange={(e) => set({ pairs: e.target.value })} />
              </label>
              <label>
                <span className="f">If a domain already has that record</span>
                <select aria-label="If a domain already has that record" value={draft.policy} onChange={(e) => set({ policy: e.target.value as ClonePolicy })}>
                  <option value="usual">Replace A, AAAA, CNAME, SPF and DMARC; add others alongside</option>
                  <option value="skip">Leave it as it is</option>
                  <option value="both">Keep both (SPF and DMARC are still replaced)</option>
                </select>
              </label>
            </div>
          </details>
        </div>

        <div className="step">
          <div className="stephead"><span className="num" aria-hidden="true">3</span><label htmlFor="copy-to">Copy to (one domain per line)</label></div>
          <textarea id="copy-to" className="full m" rows={6} value={draft.to} placeholder={"example.net\nexample.org"} onChange={(e) => set({ to: e.target.value })} />
          <p className="note">
            {plural(targets.zones.length, "domain")} found{targets.hasSource ? ` (${source.name} itself is left out)` : ""}. A domain must already be in Cloudflare: add new ones on Add domains first.
          </p>
          {targets.missing.length > 0 && (
            <p className="note warntext">Not in this Cloudflare account, left out: {targets.missing.slice(0, 20).join(", ")}{targets.missing.length > 20 ? ` and ${targets.missing.length - 20} more` : ""}</p>
          )}
        </div>

        <div className="step">
          <div className="stephead"><span className="num" aria-hidden="true">4</span><span>Review and apply</span></div>
          {busy ? (
            <p className="note" role="status">Reading what those domains already have: {busy.done} of {busy.total}… <progress max={busy.total} value={busy.done} aria-label="Reading domains" /></p>
          ) : (
            <button className="btn primary" disabled={count === 0 || targets.zones.length === 0} onClick={() => void review()}>
              Review changes for {plural(targets.zones.length, "domain")}
            </button>
          )}
          <p className="note">Nothing is sent to Cloudflare until you press Apply on the next page.</p>
        </div>
      </>)}
    </section>
  );
}
