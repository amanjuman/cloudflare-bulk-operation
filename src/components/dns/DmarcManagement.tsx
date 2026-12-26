import { useEffect, useState } from "react";
import { ApiError, apiFetch } from "../../lib/api";
import type { Credentials } from "../../lib/credentials";
import type { Zone } from "../../lib/dns";
import { mapPool, withRetry } from "../../lib/runner";
import { useRunner } from "../../lib/useRunner";
import { RunView } from "../RunView";

type Props = { zones: Zone[]; credentials: Credentials; /** Called after a change, so the DMARC records can be reloaded. */ onChanged: () => void };
type Status = { enabled: boolean; status?: string } | { error: string };

/** Cloudflare's status codes for a zone's DMARC Management setup, in plain words. */
const NOTES: Record<string, string> = {
  "missing-dmarc-report": "No DMARC record yet; turning it on adds one.",
  "missing-dmarc-rua": "The DMARC record does not send reports to Cloudflare yet; turning it on adds Cloudflare's address.",
  "multiple-dmarc-reports": "More than one DMARC record; keep only one.",
  "cname-on-dmarc-record": "_dmarc is a CNAME, so Cloudflare cannot add its report address.",
  "unauthorized-reporting-domain": "The DMARC record reports to a domain that has not authorised it.",
};

export function DmarcManagement({ zones, credentials, onChanged }: Props) {
  const [statuses, setStatuses] = useState<Map<string, Status>>(new Map());
  const [confirm, setConfirm] = useState<{ enabled: boolean; zones: Zone[] } | null>(null);
  const [reload, setReload] = useState(0);
  const [show, setShow] = useState<"all" | "off" | "on" | "error">("all");
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const run = useRunner();

  useEffect(() => {
    let live = true;
    setStatuses(new Map());
    void mapPool(zones, 4, async (z) => {
      let s: Status;
      try {
        const { result } = await withRetry(() => apiFetch<{ enabled: boolean; status?: string }>("GET", `/api/zones/${z.id}/dmarc_management`, { credentials }));
        s = { enabled: !!result.enabled, status: result.status };
      } catch (e) {
        s = { error: e instanceof ApiError ? e.cloudflareMessage : String(e) };
      }
      if (live) setStatuses((m) => new Map(m).set(z.id, s));
    });
    return () => {
      live = false;
    };
  }, [zones, credentials, reload]);

  const isOn = (z: Zone) => { const s = statuses.get(z.id); return !!s && "enabled" in s && s.enabled; };
  const isOff = (z: Zone) => { const s = statuses.get(z.id); return !!s && "enabled" in s && !s.enabled; };
  const isError = (z: Zone) => { const s = statuses.get(z.id); return !!s && "error" in s; };
  const shown = zones.filter(show === "off" ? isOff : show === "on" ? isOn : show === "error" ? isError : () => true);
  // Buttons act on the ticked domains, or on every domain shown when none is ticked.
  const target = ticked.size ? shown.filter((z) => ticked.has(z.id)) : shown;
  const off = target.filter(isOff);
  const on = target.filter(isOn);
  const toggle = (id: string) => setTicked((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allTicked = shown.length > 0 && shown.every((z) => ticked.has(z.id));
  const plural = (n: number) => `${n} domain${n === 1 ? "" : "s"}`;

  function start(c: { enabled: boolean; zones: Zone[] }) {
    void run.start(c.zones.map((z) => ({
      id: z.id,
      label: z.name,
      group: c.enabled ? "Turn on DMARC Management" : "Turn off DMARC Management",
      run: () => apiFetch("PATCH", `/api/zones/${z.id}/dmarc_management`, { body: { enabled: c.enabled }, credentials }),
    })));
  }

  return (
    <section className="panel" aria-label="Cloudflare DMARC Management">
      <h2>Cloudflare DMARC Management</h2>
      <p className="note">
        Cloudflare collects your domains' DMARC reports and shows them in the dashboard under Email → DMARC Management. Turning it on adds
        Cloudflare's report address to the DMARC record, or creates a record where there is none. First reports can take up to 24 hours.
        Works on whole domains only (not subdomain setups).
      </p>
      {run.state ? (
        <RunView state={run.state} controls={run.controls} closeLabel="Done"
          onClose={() => { run.clear(); setConfirm(null); setTicked(new Set()); setReload((n) => n + 1); onChanged(); }} />
      ) : confirm ? (
        <div className="panel warnbox">
          <p>Turn {confirm.enabled ? "on" : "off"} Cloudflare DMARC Management for {plural(confirm.zones.length)}:</p>
          <p className="m wrap">{confirm.zones.map((z) => z.name).join(", ")}</p>
          <div className="row actions">
            <button className="btn primary" onClick={() => start(confirm)}>Confirm: turn {confirm.enabled ? "on" : "off"} for {plural(confirm.zones.length)}</button>
            <button className="btn link" onClick={() => setConfirm(null)}>Cancel</button>
          </div>
        </div>
      ) : (
        <>
          <div className="row toolbar">
            <label htmlFor="dmarc-show" className="note">Show</label>
            <select id="dmarc-show" value={show} onChange={(e) => { setShow(e.target.value as typeof show); setTicked(new Set()); }}>
              <option value="all">All ({zones.length})</option>
              <option value="off">Off ({zones.filter(isOff).length})</option>
              <option value="on">On ({zones.filter(isOn).length})</option>
              {zones.some(isError) && <option value="error">Could not check ({zones.filter(isError).length})</option>}
            </select>
            <button className="btn primary" disabled={off.length === 0} onClick={() => setConfirm({ enabled: true, zones: off })}>Turn on for {plural(off.length)}</button>
            <button className="btn" disabled={on.length === 0} onClick={() => setConfirm({ enabled: false, zones: on })}>Turn off for {plural(on.length)}</button>
            {statuses.size < zones.length && <span className="note" role="status">Checking {statuses.size} of {zones.length}…</span>}
            {ticked.size > 0 && <span className="note">{ticked.size} ticked · <button className="btn link" onClick={() => setTicked(new Set())}>Clear</button></span>}
          </div>
          <div className="tablewrap">
            <table>
              <thead><tr><th><input type="checkbox" aria-label="Select all shown" checked={allTicked} onChange={() => setTicked(allTicked ? new Set() : new Set(shown.map((z) => z.id)))} /></th><th>Domain</th><th>DMARC Management</th><th>Note</th></tr></thead>
              <tbody>
                {shown.map((z) => {
                  const s = statuses.get(z.id);
                  return (
                    <tr key={z.id}>
                      <td><input type="checkbox" aria-label={`Select ${z.name}`} checked={ticked.has(z.id)} onChange={() => toggle(z.id)} /></td>
                      <td>{z.name}</td>
                      <td>{!s ? "…" : "error" in s ? <span className="pill bad">Could not check</span> : <span className={`pill ${s.enabled ? "ok" : "info"}`}>{s.enabled ? "On" : "Off"}</span>}</td>
                      <td className="wrap">{!s ? "" : "error" in s ? s.error : s.status ? NOTES[s.status] ?? s.status : s.enabled ? "Receiving reports" : ""}</td>
                    </tr>
                  );
                })}
                {shown.length === 0 && <tr><td colSpan={4} className="note">No domain matches this filter.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
