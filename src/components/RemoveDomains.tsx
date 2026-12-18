import { useRef, useState } from "react";
import { ApiError, apiFetch } from "../lib/api";
import type { Credentials } from "../lib/credentials";
import type { Domain } from "../lib/domains";

type Props = { domains: Domain[]; credentials: Credentials; onClose: () => void };
type Result = "waiting" | "removing" | "removed" | "failed" | "stopped";
const PILL: Record<Result, string> = { waiting: "info", removing: "info", removed: "ok", failed: "bad", stopped: "info" };

export function RemoveDomains({ domains, credentials, onClose }: Props) {
  const n = domains.length;
  const noun = `${n} domain${n === 1 ? "" : "s"}`;
  const [typed, setTyped] = useState("");
  const [results, setResults] = useState<{ result: Result; error?: string }[] | null>(null);
  const [running, setRunning] = useState(false);
  const stop = useRef(false);

  async function run() {
    const list = domains.map(() => ({ result: "waiting" as Result, error: undefined as string | undefined }));
    const update = (i: number, r: Result, error?: string) => {
      list[i] = { result: r, error };
      setResults([...list]);
    };
    setResults([...list]);
    setRunning(true);
    stop.current = false;
    for (let i = 0; i < n; i++) {
      if (stop.current) {
        update(i, "stopped");
        continue;
      }
      update(i, "removing");
      try {
        await apiFetch("DELETE", `/api/zones/${domains[i]!.id}`, { credentials });
        update(i, "removed");
      } catch (err) {
        update(i, "failed", err instanceof ApiError ? err.cloudflareMessage : String(err));
      }
    }
    setRunning(false);
  }

  const count = (r: Result) => results?.filter((x) => x.result === r).length ?? 0;
  return (
    <main>
      <h1>Remove domains</h1>
      {results === null ? (
        <p className="sub">
          These {noun} will be removed from Cloudflare, with all their DNS records and settings. This cannot be undone.
        </p>
      ) : (
        <p className="sub">
          {running
            ? `Removing… ${results.filter((r) => r.result !== "waiting" && r.result !== "removing").length} of ${n} done.`
            : `Done: ${count("removed")} removed · ${count("failed")} failed${count("stopped") ? ` · ${count("stopped")} stopped` : ""}.`}
        </p>
      )}
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Domain</th><th>Account</th><th>Status</th>{results && <th>Result</th>}</tr>
          </thead>
          <tbody>
            {domains.map((d, i) => (
              <tr key={d.id}>
                <td>{d.name}</td>
                <td>{d.account}</td>
                <td>{d.status}</td>
                {results && (
                  <td className="wrap">
                    <span className={`pill ${PILL[results[i]!.result]}`}>{results[i]!.result}</span>
                    {results[i]!.error && <div className="note">{results[i]!.error}</div>}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {results === null ? (
        <div className="panel">
          <label className="f" htmlFor="remove-confirm">Type {n} to confirm</label>
          <div className="row actions">
            <input id="remove-confirm" type="text" inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            <button className="btn danger" disabled={typed.trim() !== String(n)} onClick={run}>Remove {noun}</button>
            <button className="btn link" onClick={onClose}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="row actions">
          {running && <button className="btn danger" onClick={() => (stop.current = true)}>Stop</button>}
          <button className="btn primary" disabled={running} onClick={onClose}>Back to domains</button>
        </div>
      )}
    </main>
  );
}
