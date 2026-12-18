import type { RunState } from "../lib/runner";
import { downloadText, toCsv } from "../lib/csv";

type Controls = { pause: () => void; resume: () => void; stop: () => void; retryFailed: () => void };
type Props = { state: RunState; controls: Controls; onClose: () => void; closeLabel?: string };

/** Progress bar, pause / resume / stop, then a summary by group and a failures table. */
export function RunView({ state, controls, onClose, closeLabel = "Close" }: Props) {
  const { tasks, running, paused } = state;
  const count = (s: string) => tasks.filter((t) => t.status === s).length;
  const finished = tasks.length - count("waiting") - count("running");
  const failed = tasks.filter((t) => t.status === "failed");
  const groups = [...new Set(tasks.map((t) => t.group ?? ""))];

  return (
    <div className="panel runview">
      <div className="row">
        <progress max={tasks.length} value={finished} aria-label="Progress" />
        <span role="status">
          {running ? (paused ? "Paused" : "Working") : "Finished"}: {finished} of {tasks.length} · {count("done")} done · {count("failed")} failed
          {count("stopped") ? ` · ${count("stopped")} stopped` : ""}
        </span>
      </div>
      {!running && groups.some(Boolean) && (
        <p className="note">
          {groups.map((g) => `${g}: ${tasks.filter((t) => (t.group ?? "") === g && t.status === "done").length}`).join(" · ")}
        </p>
      )}
      <div className="row actions">
        {running && !paused && <button className="btn" onClick={controls.pause}>Pause</button>}
        {running && paused && <button className="btn" onClick={controls.resume}>Resume</button>}
        {running && <button className="btn danger" onClick={controls.stop}>Stop</button>}
        {!running && (failed.length > 0 || count("stopped") > 0) && (
          <button className="btn" onClick={controls.retryFailed}>Retry failed{count("stopped") ? " and stopped" : ""}</button>
        )}
        {!running && failed.length > 0 && (
          <button className="btn" onClick={() => downloadText(`cfbm-failures-${new Date().toISOString().slice(0, 10)}.csv`,
            toCsv(["item", "action", "error"], failed.map((t) => [t.label, t.group ?? "", t.error ?? ""])))}>
            Download failures (CSV)
          </button>
        )}
        <span className="grow" />
        <button className="btn primary" disabled={running} onClick={onClose}>{closeLabel}</button>
      </div>
      {failed.length > 0 && (
        <div className="tablewrap">
          <table aria-label="Failures">
            <thead><tr><th>Item</th><th>Action</th><th>Cloudflare said</th></tr></thead>
            <tbody>
              {failed.map((t) => (
                <tr key={t.id}><td>{t.label}</td><td>{t.group}</td><td className="wrap">{t.error}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
