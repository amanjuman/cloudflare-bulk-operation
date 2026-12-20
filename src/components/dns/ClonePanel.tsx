import { useMemo, useState } from "react";
import { cloneRows, DASHED, DOMAIN, stageClone, type CloneRow, type ClonePolicy } from "../../lib/cloneZone";
import type { DnsRecord, Zone } from "../../lib/dns";
import type { Stage } from "./panels";

type Override = Partial<Pick<CloneRow, "include" | "content">>;

function parsePairs(text: string): [string, string][] {
  return text.split(/\r?\n/).flatMap((line) => {
    const m = /^(.*?)\s*(?:→|=>|->)\s*(.*)$/.exec(line.trim());
    return m && m[1] ? [[m[1], m[2] ?? ""] as [string, string]] : [];
  });
}
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Copies one loaded domain's records to other loaded domains, rewriting the old domain's name. */
export function ClonePanel({ zones, records, onStage, onClose }: { zones: Zone[]; records: DnsRecord[]; onStage: Stage; onClose: () => void }) {
  const [from, setFrom] = useState("");
  const [targets, setTargets] = useState<Set<string>>(new Set());
  const [pairs, setPairs] = useState("");
  const [policy, setPolicy] = useState<ClonePolicy>("usual");
  const [overrides, setOverrides] = useState<Record<string, Override>>({});
  const source = zones.find((z) => z.id === from);

  const base = useMemo(
    () => (source ? cloneRows(records.filter((r) => r.zoneId === source.id), source.name, parsePairs(pairs)) : []),
    [source, records, pairs],
  );
  const rows = base.map((r) => ({ ...r, ...overrides[r.key] }));
  const chosen = zones.filter((z) => targets.has(z.id));
  const count = rows.filter((r) => r.include).length;
  const set = (key: string, o: Override) => setOverrides((m) => ({ ...m, [key]: { ...m[key], ...o } }));
  const seen = new Map<string, number>();
  const labelFor = (r: CloneRow) => {
    const l = `${r.type} ${r.name}`;
    const n = (seen.get(l) ?? 0) + 1;
    seen.set(l, n);
    return n === 1 ? l : `${l} (${n})`;
  };

  function pick(id: string) {
    setFrom(id);
    setOverrides({});
    setTargets(new Set(zones.filter((z) => z.id !== id).map((z) => z.id)));
  }

  return (
    <section className="panel clone" aria-label="Copy DNS to another domain">
      <div className="row"><strong className="grow">Copy DNS to another domain</strong><button className="btn link" onClick={onClose}>Close</button></div>
      {zones.length < 2 ? (
        <p className="note">
          Load both the old and the new domain above: tick them and press Load records. If the new domain is not in Cloudflare yet, add it on the Domains page first.
        </p>
      ) : (
        <>
          <div className="row">
            <label htmlFor="clone-from">Copy from</label>
            <select id="clone-from" value={from} onChange={(e) => pick(e.target.value)}>
              <option value="">Choose a domain…</option>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </select>
            {source && (
              <fieldset className="row targets">
                <legend>to</legend>
                {zones.filter((z) => z.id !== from).map((z) => (
                  <label key={z.id} className="row">
                    <input type="checkbox" checked={targets.has(z.id)} onChange={(e) => setTargets((t) => { const n = new Set(t); if (e.target.checked) n.add(z.id); else n.delete(z.id); return n; })} /> {z.name}
                  </label>
                ))}
              </fieldset>
            )}
          </div>
          {source && (
            <>
              <p className="note">
                <code>{DOMAIN}</code> stands for each new domain's name and <code>{DASHED}</code> for its dashed form, as Microsoft 365 writes it
                (for example <code>{source.name.replaceAll(".", "-")}</code>). Untick anything you do not want copied, and edit values as needed.
              </p>
              <div className="row clone-opts">
                <label className="grow">
                  <span className="f">Also replace (one per line, <code>old → new</code>), e.g. a server IP or a tenant name</span>
                  <textarea rows={2} value={pairs} placeholder={"192.0.2.1 → 198.51.100.7"} onChange={(e) => setPairs(e.target.value)} />
                </label>
                <label>
                  <span className="f">If the new domain already has that record</span>
                  <select aria-label="If the new domain already has that record" value={policy} onChange={(e) => setPolicy(e.target.value as ClonePolicy)}>
                    <option value="usual">Replace A, AAAA, CNAME, SPF and DMARC; add others alongside</option>
                    <option value="skip">Leave it as it is</option>
                    <option value="both">Keep both (SPF and DMARC are still replaced)</option>
                  </select>
                </label>
              </div>
              <div className="tablewrap">
                <table className="clonetable">
                  <thead><tr><th>Copy</th><th>Type</th><th>Name</th><th>Value on the new domain</th><th>Note</th></tr></thead>
                  <tbody>
                    {rows.map((r) => {
                      const l = labelFor(r);
                      return (
                        <tr key={r.key} className={r.include ? "" : "off"}>
                          <td><input type="checkbox" aria-label={`Copy ${l}`} checked={r.include} onChange={(e) => set(r.key, { include: e.target.checked })} /></td>
                          <td><span className={`badge t-${r.type.toLowerCase()}`}>{r.type}</span></td>
                          <td className="m">{r.name}</td>
                          <td><input aria-label={`Content ${l}`} className={`m${r.changed || r.content !== base.find((b) => b.key === r.key)?.content ? " edited" : ""}`} title={`Was: ${r.was}`} value={r.content} onChange={(e) => set(r.key, { content: e.target.value })} /></td>
                          <td className="note">{r.note}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <button className="btn primary" disabled={count === 0 || chosen.length === 0} onClick={() => { const s = stageClone(rows, chosen, records, policy); onStage(s.changes, s.skipped); }}>
                Stage {plural(count, "record")} for {plural(chosen.length, "domain")}
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
