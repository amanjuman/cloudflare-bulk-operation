import { useEffect, useMemo, useState } from "react";
import { apiFetch } from "../../lib/api";
import type { Credentials } from "../../lib/credentials";
import type { Change, DnsRecord } from "../../lib/dns";
import { checkMail, checkRemote, checkTxt, type Resolve, type TxtFinding } from "../../lib/txtCheck";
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
export function TxtCheckPanel({ records, credentials, onStage, onClose }: { records: DnsRecord[]; credentials?: Credentials; onStage: Stage; onClose: () => void }) {
  const local = useMemo(() => [...checkTxt(records), ...checkMail(records)], [records]);
  const [remote, setRemote] = useState<TxtFinding[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  useEffect(() => {
    let live = true;
    setRemote(null);
    const resolve: Resolve = async (name, type) =>
      (await apiFetch<{ status: number; answers: string[] }>("GET", `/api/dns_lookup?name=${encodeURIComponent(name)}&type=${type}`, { credentials })).result;
    void checkRemote(records, resolve, (done, total) => live && setProgress({ done, total })).then((f) => {
      if (!live) return;
      setRemote(f);
      setProgress(null);
    });
    return () => {
      live = false;
    };
  }, [records, credentials]);
  // The live count through every include: replaces the record-only estimate.
  const findings = useMemo(() => {
    const extra = remote ?? [];
    const replaced = new Set(extra.map((f) => f.key));
    return [...local.filter((f) => !replaced.has(f.key)), ...extra];
  }, [local, remote]);
  /** Only what the user changed is stored; otherwise fixes start ticked and suggestions unticked. */
  const [choice, setChoice] = useState<Map<string, boolean>>(new Map());
  const isOn = (f: TxtFinding) => choice.get(f.key) ?? !f.defaultOff;
  const fixable = findings.filter((f) => f.fixable);
  const chosen = fixable.filter(isOn);
  const advice = findings.length - fixable.length;
  const txtCount = records.filter((r) => r.type === "TXT").length;

  return (
    <section className="panel txtcheck" aria-label="TXT & SPF check">
      <div className="row"><strong className="grow">TXT & SPF check</strong><button className="btn link" onClick={onClose}>Close</button></div>
      {progress && <p className="note" role="status">Checking SPF includes and mail servers… {progress.done} of {progress.total}</p>}
      <p className="note">
        {findings.length === 0
          ? `No problems found in ${txtCount} TXT records.`
          : `${fixes(fixable.length)} and ${advice} warning${advice === 1 ? "" : "s"} in ${txtCount} TXT records. Untick any fix you do not want; suggestions start unticked; warnings are for you to decide.`}
      </p>
      {findings.length > 0 && (
        <div className="tablewrap">
          <table className="clonetable">
            <thead><tr><th>Fix</th><th>Domain</th><th>Name</th><th>Problem</th><th>Change</th></tr></thead>
            <tbody>
              {findings.map((f) => (
                <tr key={f.key} className={f.fixable && !isOn(f) ? "off" : ""}>
                  <td>
                    {f.fixable ? (
                      <input type="checkbox" aria-label={`Fix ${f.name}: ${f.title}`} checked={isOn(f)}
                        onChange={(e) => setChoice((m) => new Map(m).set(f.key, e.target.checked))} />
                    ) : <span className="pill warnp">warning</span>}
                  </td>
                  <td>{f.domain}</td>
                  <td className="m">{f.name}</td>
                  <td className="note"><strong>{f.title}</strong>{f.defaultOff && <> <span className="pill info">suggestion</span></>}<div>{f.detail}</div></td>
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
