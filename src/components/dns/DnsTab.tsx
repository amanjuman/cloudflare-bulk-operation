import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "../icons";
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
import { ClonePanel, CopyListForm } from "./ClonePanel";
import { TxtCheckPanel } from "./TxtCheckPanel";
import { DmarcManagement } from "./DmarcManagement";
import { AddRecordsPanel, DmarcPanel, EditSelectedPanel, FindReplacePanel, ImportCsvPanel, QuickChangePanel, QuickTxtPanel } from "./panels";

type Props = { accounts: Account[]; credentials: Credentials; /** "dmarc" shows only DMARC records with the DMARC form open. */ mode?: "dns" | "dmarc" | "clone" | "txtcheck" };
type PanelName = "add" | "quick" | "txt" | "edit" | "find" | "import" | "dmarc" | "clone" | "txtcheck";
type EditKey = "name" | "content" | "ttl" | "proxied" | "priority";
type RowEdit = { record: DnsRecord; focus: EditKey; name: string; content: string; ttl: string; priority: string; proxied: boolean; error?: string };
const EDIT_KEYS = new Set<string>(["name", "content", "ttl", "proxied", "priority"]);
const hasPriority = (r: DnsRecord) => r.type === "MX" || r.type === "SRV";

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

export function DnsTab({ accounts, credentials, mode = "dns" }: Props) {
  const isDmarc = mode === "dmarc";
  const isClone = mode === "clone";
  const isCheck = mode === "txtcheck";
  const loadLabel = isDmarc ? "Load DMARC" : isClone ? "Load these domains" : isCheck ? "Check these domains" : "Load records";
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
  const [editing, setEditing] = useState<RowEdit | null>(null);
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
  const [copyFrom, setCopyFrom] = useState("");
  const [copyTo, setCopyTo] = useState("");
  const [copySource, setCopySource] = useState("");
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
      if (isDmarc) setPanel("dmarc");
      if (isClone) setPanel("clone");
      if (isCheck) setPanel("txtcheck");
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
  }, [credentials, isDmarc, isClone, isCheck]);

  const cancelLoad = () => {
    abort.current?.abort();
    setLoading(false);
    setProgress(null);
  };

  const pickedZones = (domains ?? []).filter((d) => picked.has(d.id)).map(({ id, name }) => ({ id, name }));
  const recs = records ?? [];
  const isDmarcRecord = (r: DnsRecord) => r.type === "TXT" && r.name.toLowerCase().startsWith("_dmarc.");
  const tableRecs = isDmarc ? recs.filter(isDmarcRecord) : recs;
  const withoutDmarc = loaded.filter((z) => !recs.some((r) => r.zoneId === z.id && isDmarcRecord(r))).map((z) => z.name);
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

  /** A record value as the table shows it. */
  function shownValue(r: DnsRecord, k: string): string {
    if (k === "ttl") return r.ttl === 1 ? "Auto" : String(r.ttl);
    if (k === "proxied") return r.proxiable ? (r.proxied ? "Proxied" : "DNS only") : "";
    return String((r as Record<string, unknown>)[k] ?? "");
  }

  function startEdit(r: DnsRecord, focus: EditKey) {
    const c = pendingById.get(r.id);
    const cur = (c?.kind === "update" ? { ...r, ...c.patch } : r) as DnsRecord;
    setEditing({ record: r, focus: focus === "proxied" && !r.proxiable ? "content" : focus === "priority" && !hasPriority(r) ? "content" : focus,
      name: cur.name, content: cur.content, ttl: cur.ttl === 1 ? "Auto" : String(cur.ttl), priority: String(cur.priority ?? ""), proxied: !!cur.proxied });
  }

  function saveEdit() {
    if (!editing) return;
    const r = editing.record;
    const fail = (error: string) => setEditing({ ...editing, error });
    const name = editing.name.trim(), content = editing.content.trim(), t = editing.ttl.trim();
    if (!name || !content) return fail("Name and content can't be empty.");
    const ttl = t.toLowerCase() === "auto" ? 1 : /^\d+$/.test(t) ? Number(t) : NaN;
    if (!(ttl === 1 || (ttl >= 30 && ttl <= 86400))) return fail("TTL must be Auto or a number of seconds (30–86400).");
    const priority = Number(editing.priority);
    if (hasPriority(r) && !(/^\d+$/.test(editing.priority.trim()) && priority <= 65535)) return fail("Priority must be a number from 0 to 65535.");
    const patch: Partial<DnsRecord> = {};
    if (name !== r.name) patch.name = name;
    if (content !== r.content) patch.content = content;
    if (ttl !== r.ttl) patch.ttl = ttl;
    if (hasPriority(r) && priority !== r.priority) patch.priority = priority;
    if (r.proxiable && editing.proxied !== !!r.proxied) patch.proxied = editing.proxied;
    const n = Object.keys(patch).length;
    // Replaces any earlier edit of this record, so changing a value back undoes it.
    setPending((p) => {
      const rest = p.filter((c) => changeKey(c) !== `r:${r.id}`);
      return n ? [...rest, { kind: "update", zoneId: r.zoneId, domain: r.domain, recordId: r.id, before: r, patch } as Change] : rest;
    });
    if (n) feedback.show("stage", `Staged the edit of ${r.type} ${r.name}. Review it under Pending changes.`, true);
    setEditing(null);
  }

  function editCell(e: RowEdit, k: string) {
    const r = e.record;
    const keys = (ev: Pick<KeyboardEvent, "key" | "preventDefault" | "stopPropagation">) => {
      if (ev.key === "Enter") { ev.preventDefault(); saveEdit(); }
      if (ev.key === "Escape") { ev.stopPropagation(); setEditing(null); }
    };
    const set = (v: Partial<RowEdit>) => setEditing({ ...e, ...v, error: undefined });
    if (k === "name") return <input aria-label="Name" className="cellinput" autoFocus={e.focus === "name"} value={e.name} onChange={(ev) => set({ name: ev.target.value })} onKeyDown={keys} />;
    if (k === "content") return <input aria-label="Content" className="cellinput m wide" autoFocus={e.focus === "content"} value={e.content} onChange={(ev) => set({ content: ev.target.value })} onKeyDown={keys} />;
    if (k === "ttl") return <input aria-label="TTL" className="cellinput narrow" autoFocus={e.focus === "ttl"} value={e.ttl} onChange={(ev) => set({ ttl: ev.target.value })} onKeyDown={keys} />;
    if (k === "priority" && hasPriority(r)) return <input aria-label="Priority" className="cellinput narrow" autoFocus={e.focus === "priority"} value={e.priority} onChange={(ev) => set({ priority: ev.target.value })} onKeyDown={keys} />;
    if (k === "proxied" && r.proxiable) return (
      <select aria-label="Proxied" className="cellinput" autoFocus={e.focus === "proxied"} value={String(e.proxied)} onChange={(ev) => set({ proxied: ev.target.value === "true" })} onKeyDown={keys}>
        <option value="true">Proxied</option><option value="false">DNS only</option>
      </select>
    );
    return undefined;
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
          <button className="btn primary" disabled={pending.length === 0} onClick={apply}>Apply {pending.length} change{pending.length === 1 ? "" : "s"}</button>
          <button className="btn link" onClick={() => setView("work")}>Back</button>
        </div>
      </main>
    );
  }

  return (
    <main>
      <div className="pagehead">
        <div className="grow">
          <h1>{isDmarc ? "DMARC" : isClone ? "Copy DNS to another domain" : isCheck ? "TXT & SPF check" : "DNS records"}</h1>
          <p className="sub">
            {isDmarc ? "Add or update the DMARC record of many domains at once · " : isClone ? "Copy every record of one domain to one or many others (paste a list), with the domain name rewritten · " : isCheck ? "Find and fix TXT records: missing quotes, several SPF or DMARC records, duplicates, risky SPF · " : records ? `${recs.length} records across ${loaded.length} domains · ` : ""}
            nothing is sent until you review and apply
          </p>
        </div>
        <button className="btn" onClick={() => setDrawer((o) => !o)}>Pending changes ({pending.length})</button>
        <button className="btn primary" disabled={pending.length === 0} onClick={() => { setDrawer(false); setView("preview"); }}><Icon name="eye" /> Preview and apply</button>
        {run.state && <button className="btn link" onClick={() => setView("run")}>Last results</button>}
      </div>

      <section className="panel">
        {!pickerOpen ? (
          <div className="row">
            <strong className="grow">1. Domains</strong>
            <span className="note">{loaded.length} domains loaded</span>
            <button className="btn" onClick={() => setPickerOpen(true)}>Change domains</button>
            <button className="btn" disabled={loading} onClick={() => void loadRecords(loaded)}><Icon name="refresh" /> Reload</button>
          </div>
        ) : isClone ? (<>
        <div className="row"><strong className="grow">1. Choose the domain to copy from and paste the domains to copy to</strong>
          {loading && progress && (
            <>
              <span className="note" role="status">Loading {progress.done} of {progress.total} domains…</span>
              <progress max={progress.total} value={progress.done} aria-label="Loading records" />
              <button className="btn" onClick={cancelLoad}>Cancel</button>
            </>
          )}
        </div>
        {domainsError ? <div className="alert" role="alert">{domainsError}</div> : domains === null ? <p className="sub">Loading domains…</p> : (
          <CopyListForm domains={domains.map(({ id, name }) => ({ id, name }))} from={copyFrom} to={copyTo} onFrom={setCopyFrom} onTo={setCopyTo}
            onLoad={(source, targets) => { setCopySource(source.id); void loadRecords([source, ...targets]); }} />
        )}
        </>) : (<>
        <div className="row"><strong className="grow">1. {isCheck ? "Pick the domains to check" : "Pick domains"} ({picked.size} picked)</strong>
          {loading && progress ? (
            <>
              <span className="note" role="status">Loading {progress.done} of {progress.total} domains…</span>
              <progress max={progress.total} value={progress.done} aria-label="Loading records" />
              <button className="btn" onClick={cancelLoad}>Cancel</button>
            </>
          ) : (
            <button className="btn primary" disabled={picked.size === 0} onClick={() => void loadRecords(pickedZones)}><Icon name="download" /> {loadLabel} ({picked.size})</button>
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
          <strong className="grow">2. {isDmarc ? "DMARC records" : "Records"}{loaded.length ? ` of ${loaded.length} domains` : ""}</strong>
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
          <div className="emptystate">
            <span className="art"><Icon name={isDmarc ? "mail" : isClone ? "copy" : "table"} size={30} /></span>
            <strong>{isDmarc ? "No DMARC loaded yet" : "No records loaded yet"}</strong>
            <span>{isClone
              ? "Choose the domain to copy from above and paste the domains to copy to, one per line, then load them. Add any new domain on Add domains first if it is not in Cloudflare yet."
              : `Tick the domains above and press ${loadLabel}.`} Nothing changes until you review and apply.</span>
          </div>
        ) : (
          <>
            {isDmarc && (
              <p className="note">{withoutDmarc.length ? `No DMARC record yet: ${withoutDmarc.join(", ")}` : "Every loaded domain has a DMARC record."}</p>
            )}
            {isDmarc && <DmarcManagement zones={loaded} credentials={credentials} onChanged={() => void loadRecords(loaded)} />}
            {isDmarc ? (
            <div className="row toolbar">
              <button className="btn" onClick={() => setPanel("dmarc")}><Icon name="mail" /> DMARC settings</button>
              <button className="btn danger" disabled={selectedRecords.length === 0} onClick={() => stage(planDelete(selectedRecords))}><Icon name="trash" /> Delete selected ({selectedRecords.length})</button>
            </div>
            ) : (
            <div className="row toolbar">
              <button className="btn" onClick={() => setPanel("add")}><Icon name="plus" /> Add records</button>
              <button className="btn" onClick={() => setPanel("quick")}><Icon name="zap" /> Quick change</button>
              <button className="btn" onClick={() => setPanel("txt")}><Icon name="text" /> Quick TXT</button>
              <button className="btn" onClick={() => setPanel("dmarc")}><Icon name="mail" /> DMARC</button>
              <button className="btn" onClick={() => setPanel("find")}><Icon name="search" /> Find and replace</button>
              <button className="btn" onClick={() => setPanel("import")}><Icon name="upload" /> Import CSV</button>
              <button className="btn" onClick={() => setPanel("clone")}><Icon name="copy" /> Copy to another domain</button>
              <button className="btn" disabled={selectedRecords.length === 0} onClick={() => setPanel("edit")}><Icon name="edit" /> Edit selected ({selectedRecords.length})</button>
              <button className="btn danger" disabled={selectedRecords.length === 0} onClick={() => stage(planDelete(selectedRecords))}><Icon name="trash" /> Delete selected ({selectedRecords.length})</button>
            </div>
            )}
            {panel === "add" && <AddRecordsPanel zones={loaded} records={recs} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "quick" && <QuickChangePanel zones={loaded} records={recs} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "dmarc" && <DmarcPanel zones={loaded} records={recs} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "txt" && <QuickTxtPanel zones={loaded} records={recs} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "edit" && <EditSelectedPanel selected={selectedRecords} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "find" && <FindReplacePanel records={shown} onStage={stage} onSelect={(ids) => setSelected(new Set(ids))} onClose={() => setPanel(null)} />}
            {panel === "txtcheck" && <TxtCheckPanel records={recs} credentials={credentials} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "clone" && <ClonePanel key={loaded.map((z) => z.id).join()} zones={loaded} records={recs} defaultFrom={copySource} onStage={stage} onClose={() => setPanel(null)} />}
            {panel === "import" && <ImportCsvPanel zones={loaded} allZones={(domains ?? []).map(({ id, name }) => ({ id, name }))} records={recs} onStage={stage} onClose={() => setPanel(null)} />}
            <DataTable rows={tableRecs} columns={RECORD_COLUMNS} rowId={(r) => r.id} selected={selected} onSelected={setSelected} noun="record"
              searchPlaceholder="Search records" exportName={isDmarc ? "dmarc-records" : "dns-records"} feedback={feedback} extraFilter={focusFilter} onShownChange={setShown} slashFocus
              rowLabel={(r) => `${r.domain} ${r.type} ${r.name} ${r.content}`}
              rowClass={(r) => (pendingById.get(r.id)?.kind === "delete" ? "staged-delete" : undefined)}
              cellClass={(r, k) => { const c = pendingById.get(r.id); return c?.kind === "update" && k in c.patch ? "edited" : undefined; }}
              cellTitle={(r, k) => {
                const c = pendingById.get(r.id);
                return c?.kind === "update" && k in c.patch && editing?.record.id !== r.id ? `Was: ${shownValue(r, k)}` : undefined;
              }}
              renderCell={(r, k) => {
                if (editing?.record.id === r.id) return editCell(editing, k);
                const c = pendingById.get(r.id);
                return c?.kind === "update" && k in c.patch ? shownValue({ ...r, ...c.patch } as DnsRecord, k) : undefined;
              }}
              rowActions={(r) => editing?.record.id === r.id ? (
                <div className="row nowrap">
                  <button className="btn primary sm" onClick={saveEdit}>Save</button>
                  <button className="btn sm" onClick={() => setEditing(null)}>Cancel</button>
                  {editing.error && <span role="alert" className="warntext">{editing.error}</span>}
                </div>
              ) : (
                <button className="btn icon" aria-label={`Edit ${r.type} ${r.name}`} title="Edit this record"
                  disabled={pendingById.get(r.id)?.kind === "delete"} onClick={() => startEdit(r, "content")}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                </button>
              )}
              onCellDoubleClick={(r, k) => {
                if (editing?.record.id === r.id || pendingById.get(r.id)?.kind === "delete") return;
                startEdit(r, EDIT_KEYS.has(k) ? (k as EditKey) : "content");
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
          <button className="btn primary" disabled={pending.length === 0} onClick={() => { setDrawer(false); setView("preview"); }}><Icon name="eye" /> Preview and apply</button>
        </aside>
      )}
    </main>
  );
}
