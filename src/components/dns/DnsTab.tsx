import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiFetch, type Account } from "../../lib/api";
import type { Credentials } from "../../lib/credentials";
import { changeKey, loadRecords as loadZoneRecords, mergeChanges, planDelete, planEdit, toApiBody, updateBody, type Change, type DnsRecord, type Skip, type Zone } from "../../lib/dns";
import { listAllDomains, type Domain } from "../../lib/domains";
import type { Task } from "../../lib/runner";
import { useEscape } from "../../lib/useEscape";
import { useFlash } from "../../lib/useFlash";
import { useRunner } from "../../lib/useRunner";
import { DataTable, type Column } from "../DataTable";
import { RunView } from "../RunView";
import { AddRecordsPanel, DmarcPanel, EditSelectedPanel, FindReplacePanel, ImportCsvPanel, QuickChangePanel, QuickTxtPanel } from "./panels";

type Props = { accounts: Account[]; credentials: Credentials };
type PanelName = "add" | "quick" | "txt" | "edit" | "find" | "import" | "dmarc";
type Inline = { record: DnsRecord; key: "name" | "content" | "ttl" | "proxied" | "priority"; value: string };

const PICKER_COLUMNS: Column<Domain>[] = [
  { key: "name", label: "Domain", kind: "text" },
  { key: "status", label: "Status", kind: "choice", choices: ["active", "pending", "moved"] },
  { key: "account", label: "Account", kind: "text" },
];

export const describeChange = (c: Change): { action: string; what: string; detail: string } => {
  if (c.kind === "create") return { action: "Create", what: `${c.record.type} ${c.record.name}`, detail: c.record.content };
  if (c.kind === "delete") return { action: "Delete", what: `${c.record.type} ${c.record.name}`, detail: c.record.content };
  const before = c.before as unknown as Record<string, unknown>;
  const detail = Object.entries(c.patch)
    .filter(([k, v]) => String(before[k]) !== String(v))
    .map(([k, v]) => `${k}: ${String(before[k])} → ${String(v)}`)
    .join("; ");
  return { action: "Update", what: `${c.before.type} ${c.before.name}`, detail: detail || "no change" };
};

export function DnsTab({ accounts, credentials }: Props) {
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [domainsError, setDomainsError] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState<Zone[]>([]);
  const [records, setRecords] = useState<DnsRecord[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [recordsError, setRecordsError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState<DnsRecord[]>([]);
  const [focus, setFocus] = useState("");
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [pending, setPending] = useState<Change[]>([]);
  const [skipped, setSkipped] = useState<Skip[]>([]);
  const [drawer, setDrawer] = useState(false);
  const [view, setView] = useState<"work" | "preview" | "run">("work");
  const [inline, setInline] = useState<Inline | null>(null);
  const pickerFeedback = useFlash();
  const feedback = useFlash();
  const run = useRunner();
  useEscape(drawer, useCallback(() => setDrawer(false), []));

  useEffect(() => {
    listAllDomains(accounts, credentials).then(setDomains, (e) => setDomainsError(e instanceof ApiError ? e.cloudflareMessage : String(e)));
  }, [accounts, credentials]);

  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failedLoads, setFailedLoads] = useState<{ domain: string; message: string }[]>([]);
  const abort = useRef<AbortController | null>(null);
  const [pickerOpen, setPickerOpen] = useState(true);
  const recordsRef = useRef<HTMLElement | null>(null);

  const loadRecords = useCallback(async (zones: Zone[]) => {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setLoading(true);
    setRecordsError("");
    setFailedLoads([]);
    setProgress({ done: 0, total: zones.length });
    try {
      const r = await loadZoneRecords(zones, { credentials, signal: ac.signal, onProgress: (done, total) => setProgress({ done, total }) });
      if (ac.signal.aborted) return;
      const ok = new Set(r.records.map((x) => x.zoneId));
      const failedNames = new Set(r.failed.map((f) => f.domain));
      setRecords(r.records);
      setLoaded(zones.filter((z) => ok.has(z.id) || !failedNames.has(z.name)));
      setFailedLoads(r.failed);
      setSelected(new Set());
      setFocus("");
      // Fold the picker away and bring the records into view, so the result of loading is visible.
      setPickerOpen(false);
      requestAnimationFrame(() => recordsRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
    } catch (e) {
      setRecordsError(e instanceof ApiError ? e.cloudflareMessage : String(e));
    } finally {
      if (abort.current === ac) {
        setLoading(false);
        setProgress(null);
      }
    }
  }, [credentials]);

  const cancelLoad = () => {
    abort.current?.abort();
    setLoading(false);
    setProgress(null);
  };

  const pickedZones = (domains ?? []).filter((d) => picked.has(d.id)).map(({ id, name }) => ({ id, name }));
  const recs = records ?? [];
  const selectedRecords = recs.filter((r) => selected.has(r.id));
  const focusFilter = useCallback((r: DnsRecord) => !focus || r.zoneId === focus, [focus]);

  const pendingById = useMemo(() => {
    const m = new Map<string, Change>();
    for (const c of pending) if (c.kind !== "create") m.set(c.kind === "update" ? c.recordId : c.record.id, c);
    return m;
  }, [pending]);

  function stage(changes: Change[], skips: Skip[] = []) {
    setPending((p) => mergeChanges(p, changes));
    setSkipped((s) => [...s, ...skips]);
    feedback.show("stage", `Staged ${changes.length} change${changes.length === 1 ? "" : "s"}${skips.length ? `; ${skips.length} skipped` : ""}. Review them under Pending changes.`, changes.length > 0 || skips.length === 0);
    setPanel(null);
  }

  function apply() {
    const order = { delete: 0, update: 1, create: 2 } as const;
    const list = [...pending].sort((a, b) => order[a.kind] - order[b.kind]);
    const tasks: Task[] = list.map((c) => {
      const d = describeChange(c);
      const base = `/api/zones/${c.zoneId}/dns_records`;
      return {
        id: changeKey(c),
        label: `${c.domain}: ${d.what} ${d.detail}`,
        group: d.action === "Create" ? "Created" : d.action === "Update" ? "Updated" : "Deleted",
        retry: c.kind === "create" ? "rateLimit" : "all",
        run: () =>
          c.kind === "create"
            ? apiFetch("POST", base, { body: toApiBody(c.record), credentials })
            : c.kind === "update"
              ? apiFetch("PATCH", `${base}/${c.recordId}`, { body: updateBody(c.before, c.patch), credentials })
              : apiFetch("DELETE", `${base}/${c.record.id}`, { credentials }),
      };
    });
    setView("run");
    void run.start(tasks);
  }

  function finishRun() {
    setPending([]);
    setSkipped([]);
    setView("work");
    void loadRecords(loaded);
  }

  const RECORD_COLUMNS: Column<DnsRecord>[] = [
    { key: "domain", label: "Domain", kind: "text" },
    { key: "type", label: "Type", kind: "choice", choices: ["A", "AAAA", "CNAME", "TXT", "MX", "NS", "SRV", "CAA"], render: (r) => <span className={`tbadge t-${r.type}`}>{r.type}</span> },
    { key: "name", label: "Name", kind: "text" },
    { key: "content", label: "Content", kind: "text", mono: true },
    { key: "ttl", label: "TTL", kind: "number", render: (r) => (r.ttl === 1 ? "Auto" : String(r.ttl)) },
    { key: "priority", label: "Priority", kind: "number" },
    { key: "proxied", label: "Proxied", kind: "bool", render: (r) => (r.proxiable ? (r.proxied ? <span className="proxied">● Proxied</span> : "DNS only") : "") },
  ];

  // Results stay reachable until the next run.
  if (view === "run" && run.state) {
    return (
      <main>
        <h1>Applying DNS changes</h1>
        <RunView state={run.state} controls={run.controls} closeLabel="Back to records" onClose={finishRun} />
      </main>
    );
  }

  if (view === "preview") {
    const groups = (["create", "update", "delete"] as const).map((k) => [k, pending.filter((c) => c.kind === k)] as const);
    return (
      <main>
        <h1>Preview DNS changes</h1>
        <p className="sub">Nothing has been sent yet. {pending.length} changes across {new Set(pending.map((c) => c.zoneId)).size} domains.</p>
        {groups.map(([k, list]) => list.length > 0 && (
          <section key={k} className="panel">
            <strong>{k === "create" ? "Create" : k === "update" ? "Update" : "Delete"} ({list.length})</strong>
            <table aria-label={`Preview ${k}`}>
              <tbody>
                {list.map((c) => {
                  const d = describeChange(c);
                  return <tr key={changeKey(c)}><td>{c.domain}</td><td>{d.what}</td><td className="m wrap">{d.detail}</td></tr>;
                })}
              </tbody>
            </table>
          </section>
        ))}
        {skipped.length > 0 && (
          <section className="panel">
            <strong>Skipped ({skipped.length})</strong>
            <table aria-label="Preview skipped"><tbody>
              {skipped.map((s, i) => <tr key={i}><td>{s.domain}</td><td className="m">{s.label}</td><td className="note">skip, {s.reason}</td></tr>)}
            </tbody></table>
          </section>
        )}
        <div className="row actions">
          <button className="btn primary" disabled={pending.length === 0} onClick={apply}>Apply {pending.length} changes</button>
          <button className="btn link" onClick={() => setView("work")}>Back</button>
        </div>
      </main>
    );
  }

  return (
    <main>
      <div className="pagehead">
        <div className="grow">
          <h1>DNS records</h1>
          <p className="sub">{records ? `${recs.length} records across ${loaded.length} domains · ` : ""}nothing is sent until you review and apply</p>
        </div>
        <button className="btn" onClick={() => setDrawer((o) => !o)}>Pending changes ({pending.length})</button>
        <button className="btn primary" disabled={pending.length === 0} onClick={() => { setDrawer(false); setView("preview"); }}>Preview and apply</button>
        {run.state && <button className="btn link" onClick={() => setView("run")}>Last results</button>}
      </div>

      <section className="panel">
        {!pickerOpen ? (
          <div className="row">
            <strong className="grow">1. Domains</strong>
            <span className="note">{loaded.length} domains loaded</span>
            <button className="btn" onClick={() => setPickerOpen(true)}>Change domains</button>
            <button className="btn" disabled={loading} onClick={() => void loadRecords(loaded)}>Reload</button>
          </div>
        ) : (<>
        <div className="row"><strong className="grow">1. Pick domains ({picked.size} picked)</strong>
          {loading && progress ? (
            <>
              <span className="note" role="status">Loading {progress.done} of {progress.total} domains…</span>
              <progress max={progress.total} value={progress.done} aria-label="Loading records" />
              <button className="btn" onClick={cancelLoad}>Cancel</button>
            </>
          ) : (
            <button className="btn primary" disabled={picked.size === 0} onClick={() => void loadRecords(pickedZones)}>Load records ({picked.size})</button>
          )}
        </div>
        {domainsError ? <div className="alert" role="alert">{domainsError}</div> : domains === null ? <p className="sub">Loading domains…</p> : (
          <DataTable rows={domains} columns={PICKER_COLUMNS} rowId={(d) => d.id} selected={picked} onSelected={setPicked} noun="domain" searchPlaceholder="Search domains to pick"
            exportName="dns-domains" feedback={pickerFeedback} selectFromListKey="name" slashFocus={false} />
        )}
        </>)}
      </section>

      <div className="dnsgrid">
      <section ref={recordsRef} className="records">
        <div className="row">
          <strong className="grow">2. Records{loaded.length ? ` of ${loaded.length} domains` : ""}</strong>
          {loaded.length > 1 && (
            <select aria-label="Show domain" value={focus} onChange={(e) => setFocus(e.target.value)}>
              <option value="">All loaded domains</option>
              {loaded.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </select>
          )}
        </div>
        {failedLoads.length > 0 && (
          <div className="alert" role="alert">
            Could not load {failedLoads.length} domain{failedLoads.length === 1 ? "" : "s"}: {failedLoads.slice(0, 10).map((f) => `${f.domain} (${f.message})`).join(", ")}
            {failedLoads.length > 10 ? ` and ${failedLoads.length - 10} more` : ""}. Their records are not shown and nothing will be changed on them.
          </div>
        )}
        {recordsError && <div className="alert" role="alert"><strong>Could not load records.</strong><div className="m">{recordsError}</div></div>}
        {records === null ? (
          <p className="note">Pick domains and press Load records.</p>
        ) : (
          <>
            <div className="row toolbar">
              <button className="btn" onClick={() => setPanel("add")}>Add records</button>
              <button className="btn" onClick={() => setPanel("quick")}>Quick change</button>
              <button className="btn" onClick={() => setPanel("txt")}>Quick TXT</button>
              <button className="btn" onClick={() => setPanel("dmarc")}>DMARC</button>
              <button className="btn" onClick={() => setPanel("find")}>Find and replace</button>
              <button className="btn" onClick={() => setPanel("import")}>Import CSV</button>
              <button className="btn" disabled={selectedRecords.length === 0} onClick={() => setPanel("edit")}>Edit selected ({selectedRecords.length})</button>
              <button className="btn danger" disabled={selectedRecords.length === 0} onClick={() => stage(planDelete(selectedRecords))}>Delete selected ({selectedRecords.length})</button>
            </div>
            {panel === "add" && <AddRecordsPanel zones={loaded} records={recs} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "quick" && <QuickChangePanel zones={loaded} records={recs} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "dmarc" && <DmarcPanel zones={loaded} records={recs} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "txt" && <QuickTxtPanel zones={loaded} records={recs} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "edit" && <EditSelectedPanel selected={selectedRecords} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "find" && <FindReplacePanel records={shown} onStage={stage} onSelect={(ids) => setSelected(new Set(ids))} onClose={() => setPanel(null)} />}
            {panel === "import" && <ImportCsvPanel zones={loaded} allZones={(domains ?? []).map(({ id, name }) => ({ id, name }))} records={recs} onStage={stage} onClose={() => setPanel(null)} />}
            {inline && (
              <div className="panel row" aria-label="Edit cell">
                <span>Edit {inline.key} of {inline.record.type} {inline.record.name}:</span>
                {inline.key === "proxied" ? (
                  <select aria-label="New value" value={inline.value} onChange={(e) => setInline({ ...inline, value: e.target.value })}>
                    <option value="true">Proxied</option><option value="false">DNS only</option>
                  </select>
                ) : (
                  <input aria-label="New value" className="grow m" autoFocus value={inline.value} onChange={(e) => setInline({ ...inline, value: e.target.value })}
                    onKeyDown={(e) => e.key === "Escape" && setInline(null)} />
                )}
                <button className="btn primary" onClick={() => {
                  const v = inline.value.trim();
                  const patch = inline.key === "ttl" ? { ttl: v.toLowerCase() === "auto" ? 1 : Number(v) } : inline.key === "priority" ? { priority: Number(v) }
                    : inline.key === "proxied" ? { proxied: v === "true" } : { [inline.key]: v };
                  stage(inline.key === "name" ? [{ kind: "update", zoneId: inline.record.zoneId, domain: inline.record.domain, recordId: inline.record.id, before: inline.record, patch }] : planEdit([inline.record], patch));
                  setInline(null);
                }}>Stage</button>
                <button className="btn link" onClick={() => setInline(null)}>Cancel</button>
              </div>
            )}
            <DataTable rows={recs} columns={RECORD_COLUMNS} rowId={(r) => r.id} selected={selected} onSelected={setSelected} noun="record"
              searchPlaceholder="Search records" exportName="dns-records" feedback={feedback} extraFilter={focusFilter} onShownChange={setShown} slashFocus
              rowLabel={(r) => `${r.domain} ${r.type} ${r.name} ${r.content}`}
              rowClass={(r) => (pendingById.get(r.id)?.kind === "delete" ? "staged-delete" : undefined)}
              cellClass={(r, k) => { const c = pendingById.get(r.id); return c?.kind === "update" && k in c.patch ? "edited" : undefined; }}
              onCellDoubleClick={(r, k) => {
                if (k === "name" || k === "content" || k === "ttl" || k === "proxied" || k === "priority") {
                  if (k === "proxied" && !r.proxiable) return;
                  setInline({ record: r, key: k, value: k === "ttl" && r.ttl === 1 ? "Auto" : String(r[k]) });
                }
              }} />
          </>
        )}
      </section>
      {pending.length > 0 && (
        <aside className="panel pendingcard" aria-label="Pending summary">
          <div className="row"><strong className="grow">Pending changes</strong><span className="count">{pending.length}</span></div>
          <ul>
            {pending.slice(0, 8).map((c) => {
              const d = describeChange(c);
              return (
                <li key={changeKey(c)}>
                  <span className={`sym ${d.action[0]!.toLowerCase()}`} aria-hidden="true">{d.action === "Create" ? "+" : d.action === "Update" ? "~" : "−"}</span>
                  <div><div><strong>{c.domain}</strong></div><div className="what">{d.what} · {d.detail}</div></div>
                </li>
              );
            })}
          </ul>
          {pending.length > 8 && <button className="btn link" onClick={() => setDrawer(true)}>and {pending.length - 8} more…</button>}
          <button className="btn primary" onClick={() => { setDrawer(false); setView("preview"); }}>Review &amp; apply {pending.length} change{pending.length === 1 ? "" : "s"}</button>
          <button className="btn link" onClick={() => { setPending([]); setSkipped([]); }}>Clear all</button>
        </aside>
      )}
      </div>

      {drawer && (
        <aside className="drawer" role="dialog" aria-label="Pending changes">
          <div className="row"><h2 className="grow">Pending changes ({pending.length})</h2>
            <button className="btn" disabled={pending.length === 0} onClick={() => { setPending([]); setSkipped([]); }}>Clear all</button>
            <button className="btn link" onClick={() => setDrawer(false)}>Close</button>
          </div>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Action</th><th>Domain</th><th>Record</th><th>Detail</th><th /></tr></thead>
              <tbody>
                {pending.map((c) => {
                  const d = describeChange(c);
                  return (
                    <tr key={changeKey(c)}>
                      <td>{d.action}</td><td>{c.domain}</td><td>{d.what}</td><td className="m wrap">{d.detail}</td>
                      <td><button className="btn link" aria-label={`Remove ${d.action} ${d.what}`} onClick={() => setPending((p) => p.filter((x) => changeKey(x) !== changeKey(c)))}>Remove</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button className="btn primary" disabled={pending.length === 0} onClick={() => { setDrawer(false); setView("preview"); }}>Preview and apply</button>
        </aside>
      )}
    </main>
  );
}
