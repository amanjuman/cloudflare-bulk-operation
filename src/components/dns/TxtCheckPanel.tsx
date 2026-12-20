import { useMemo, useState } from "react";
import type { Change, DnsRecord } from "../../lib/dns";
import { checkTxt } from "../../lib/txtCheck";
import type { Stage } from "./panels";

const fixes = (n: number) => `${n} fix${n === 1 ? "" : "es"}`;

/** Long values (DKIM keys) are shortened on screen; the full value is in the tooltip. */
function Short({ v, className }: { v: string; className?: string }) {
  const parts = (v.match(/" "/g)?.length ?? 0) + 1;
  const text = v.length > 90 ? `${v.slice(0, 50)} … ${v.slice(-25)}` : v;
  return <span className={className} title={v}>{text}{parts > 1 && v.length > 90 ? ` (${parts} quoted parts)` : ""}</span>;
}

function ChangeText({ c }: { c: Change }) {
  if (c.kind === "update") return <div className="m"><Short className="old" v={c.before.content} /> → <Short v={c.patch.content ?? ""} /></div>;
  if (c.kind === "delete") return <div className="m"><span className="pill bad">delete</span> <Short v={c.record.content} /></div>;
  return <div className="m"><Short v={c.record.content} /></div>;
}

/** Lists TXT problems in the loaded records; ticked fixes are staged into the usual preview and apply. */
export function TxtCheckPanel({ records, onStage, onClose }: { records: DnsRecord[]; onStage: Stage; onClose: () => void }) {
  const findings = useMemo(() => checkTxt(records), [records]);
  const [off, setOff] = useState<Set<string>>(new Set());
  const fixable = findings.filter((f) => f.fixable);
  const chosen = fixable.filter((f) => !off.has(f.key));
  const advice = findings.length - fixable.length;
  const txtCount = records.filter((r) => r.type === "TXT").length;

  return (
    <section className="panel txtcheck" aria-label="TXT & SPF check">
      <div className="row"><strong className="grow">TXT & SPF check</strong><button className="btn link" onClick={onClose}>Close</button></div>
      <p className="note">
        {findings.length === 0
          ? `No problems found in ${txtCount} TXT records.`
          : `${fixes(fixable.length)} and ${advice} warning${advice === 1 ? "" : "s"} in ${txtCount} TXT records. Untick any fix you do not want; warnings are for you to decide.`}
      </p>
      {findings.length > 0 && (
        <div className="tablewrap">
          <table className="clonetable">
            <thead><tr><th>Fix</th><th>Domain</th><th>Name</th><th>Problem</th><th>Change</th></tr></thead>
            <tbody>
              {findings.map((f) => (
                <tr key={f.key} className={f.fixable && off.has(f.key) ? "off" : ""}>
                  <td>
                    {f.fixable ? (
                      <input type="checkbox" aria-label={`Fix ${f.name}: ${f.title}`} checked={!off.has(f.key)}
                        onChange={(e) => setOff((s) => { const n = new Set(s); if (e.target.checked) n.delete(f.key); else n.add(f.key); return n; })} />
                    ) : <span className="pill warnp">warning</span>}
                  </td>
                  <td>{f.domain}</td>
                  <td className="m">{f.name}</td>
                  <td className="note"><strong>{f.title}</strong><div>{f.detail}</div></td>
                  <td className="wrap">{f.changes.map((c, i) => <ChangeText key={i} c={c} />)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <button className="btn primary" disabled={chosen.length === 0} onClick={() => onStage(chosen.flatMap((f) => f.changes))}>
        Stage {fixes(chosen.length)}
      </button>
    </section>
  );
}
