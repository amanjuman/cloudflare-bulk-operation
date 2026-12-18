import { useEffect, useSyncExternalStore } from "react";
import { activityStore, activityToCsv, clearActivity } from "../lib/activity";

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour12: false });

export function ActivityLog({ onClose }: { onClose: () => void }) {
  const entries = useSyncExternalStore(activityStore.subscribe, activityStore.get);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside className="drawer" role="dialog" aria-label="Activity log">
      <header className="row">
        <h2 className="grow">Activity log</h2>
        <button className="btn" disabled={entries.length === 0} onClick={() => download(`cfbm-activity-${new Date().toISOString().slice(0, 10)}.csv`, activityToCsv(entries))}>
          Download CSV
        </button>
        <button className="btn" disabled={entries.length === 0} onClick={clearActivity}>Clear</button>
        <button className="btn" onClick={onClose} aria-label="Close activity log">✕</button>
      </header>
      <p className="note">Every Cloudflare call in this visit. Kept in this page only; credentials are never shown.</p>
      {entries.length === 0 ? (
        <p className="empty">No Cloudflare calls yet in this visit.</p>
      ) : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Time</th><th>Method</th><th>Path</th><th>Status</th><th>ms</th><th>Error</th></tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="m">{clock(e.time)}</td>
                  <td className="m">{e.method}</td>
                  <td className="m">{e.path}</td>
                  <td><span className={`pill ${e.ok ? "ok" : "bad"}`}>{e.status ?? "—"}</span></td>
                  <td className="m">{e.ms}</td>
                  <td className="wrap">{e.error}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </aside>
  );
}
