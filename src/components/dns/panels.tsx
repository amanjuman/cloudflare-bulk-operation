import { useState, type ReactNode } from "react";
import { downloadText, toCsv } from "../../lib/csv";
import { dmarcValue, planDmarc, type DmarcOptions, type DmarcPolicy } from "../../lib/dmarc";
import {
  CSV_FIELDS, DEFAULT_POLICY, guessMapping, parseCsv, planAdd, planEdit, planFindReplace, planMatching, planQuickTxt,
  RECORD_TYPES, type Change, type CsvField, type DnsRecord, type Policy, type RecordInput, type Skip, type Zone,
} from "../../lib/dns";

export type Stage = (changes: Change[], skipped?: Skip[]) => void;
type Base = { zones: Zone[]; records: DnsRecord[]; onStage: Stage; onClose: () => void };

const TTLS: [number, string][] = [[1, "Auto"], [60, "1 min"], [300, "5 min"], [1800, "30 min"], [3600, "1 hour"], [14400, "4 hours"], [86400, "1 day"]];
const blank = (): RecordInput => ({ type: "A", name: "@", content: "", ttl: 1, proxied: true });

function Panel({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <section className="panel" aria-label={title}>
      <div className="row"><strong className="grow">{title}</strong><button className="btn link" onClick={onClose}>Close</button></div>
      {children}
    </section>
  );
}

function RecordFields({ value, onChange, index }: { value: RecordInput; onChange: (r: RecordInput) => void; index?: number }) {
  const sfx = index === undefined ? "" : ` ${index + 1}`;
  return (
    <div className="row recfields">
      <select aria-label={`Type${sfx}`} value={value.type} onChange={(e) => onChange({ ...value, type: e.target.value })}>
        {RECORD_TYPES.map((t) => <option key={t}>{t}</option>)}
      </select>
      <input aria-label={`Name${sfx}`} className="w-name" placeholder="@ or www" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />
      <input aria-label={`Content${sfx}`} className="grow m" placeholder={value.type === "SRV" ? "weight port target" : value.type === "CAA" ? '0 issue "letsencrypt.org"' : "content"} value={value.content} onChange={(e) => onChange({ ...value, content: e.target.value })} />
      <select aria-label={`TTL${sfx}`} value={value.ttl} onChange={(e) => onChange({ ...value, ttl: Number(e.target.value) })}>
        {TTLS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      {(value.type === "MX" || value.type === "SRV") && (
        <input aria-label={`Priority${sfx}`} className="w-num" type="number" min={0} max={65535} value={value.priority ?? 10} onChange={(e) => onChange({ ...value, priority: Number(e.target.value) })} />
      )}
      {["A", "AAAA", "CNAME"].includes(value.type) && (
        <label className="row"><input type="checkbox" aria-label={`Proxied${sfx}`} checked={value.proxied} onChange={(e) => onChange({ ...value, proxied: e.target.checked })} /> Proxied</label>
      )}
    </div>
  );
}

const withPriority = (r: RecordInput): RecordInput => (r.type === "MX" || r.type === "SRV") && r.priority === undefined ? { ...r, priority: 10 } : r;

export function AddRecordsPanel({ zones, records, onStage, onClose }: Base) {
  const [rows, setRows] = useState<RecordInput[]>([blank()]);
  const [atName, setAtName] = useState(true);
  const [atContent, setAtContent] = useState(false);
  const [policy, setPolicy] = useState<Record<string, Policy>>({ ...DEFAULT_POLICY });
  const types = [...new Set(rows.map((r) => r.type))];
  const ready = rows.filter((r) => r.content.trim());

  async function loadTemplate(file: File) {
    const [header, ...data] = parseCsv(await file.text());
    const m = guessMapping(header ?? []);
    setRows(data.map((d) => withPriority({
      type: (d[m.type] ?? "A").toUpperCase(), name: d[m.name] ?? "@", content: d[m.content] ?? "",
      ttl: Number(d[m.ttl]) || 1, priority: d[m.priority] ? Number(d[m.priority]) : undefined, proxied: /^(true|yes|1|on)$/i.test(d[m.proxied] ?? ""),
    })));
  }

  return (
    <Panel title="Add records" onClose={onClose}>
      <p className="note">Added to each of the {zones.length} loaded domains. @ in the name means the domain itself.</p>
      {rows.map((r, i) => (
        <div className="row" key={i}>
          <RecordFields index={i} value={r} onChange={(n) => setRows(rows.map((x, j) => (j === i ? withPriority(n) : x)))} />
          {rows.length > 1 && <button className="btn link" aria-label={`Remove row ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button>}
        </div>
      ))}
      <div className="row">
        <button className="btn" onClick={() => setRows([...rows, blank()])}>+ Row</button>
        <button className="btn" onClick={() => downloadText("cfbm-dns-template.csv", toCsv(["type", "name", "content", "ttl", "priority", "proxied"],
          rows.map((r) => [r.type, r.name, r.content, String(r.ttl), r.priority === undefined ? "" : String(r.priority), String(r.proxied)])))}>Save as template</button>
        <label className="btn">Load template<input type="file" accept=".csv,text/csv" hidden onChange={(e) => e.target.files?.[0] && void loadTemplate(e.target.files[0])} /></label>
      </div>
      <label className="row check"><input type="checkbox" checked={atName} onChange={(e) => setAtName(e.target.checked)} /> Replace @ in name with the domain</label>
      <label className="row check"><input type="checkbox" checked={atContent} onChange={(e) => setAtContent(e.target.checked)} /> Replace @ in content with the domain</label>
      <div className="row">
        {types.map((t) => (
          <label key={t} className="row">If a {t} record with the same name exists:
            <select aria-label={`When a ${t} record exists`} value={policy[t]} onChange={(e) => setPolicy({ ...policy, [t]: e.target.value as Policy })}>
              <option value="replace">Replace existing</option><option value="alongside">Add alongside</option><option value="skip">Skip</option>
            </select>
          </label>
        ))}
      </div>
      <button className="btn primary" disabled={ready.length === 0 || zones.length === 0} onClick={() => {
        const r = planAdd(ready, zones, records, { atInName: atName, atInContent: atContent, policy });
        onStage(r.changes, r.skipped);
      }}>Stage {ready.length} record{ready.length === 1 ? "" : "s"} × {zones.length} domains</button>
    </Panel>
  );
}

export function QuickChangePanel({ zones, records, onStage, onClose }: Base) {
  const [action, setAction] = useState<"add" | "delete">("add");
  const [rec, setRec] = useState<RecordInput>(blank());
  const [useMatch, setUseMatch] = useState(false);
  const [match, setMatch] = useState({ type: "A", name: "@", content: "*" });
  return (
    <Panel title="Quick change" onClose={onClose}>
      <div className="row">
        <select aria-label="Action" value={action} onChange={(e) => setAction(e.target.value as "add" | "delete")}>
          <option value="add">Add</option><option value="delete">Delete</option>
        </select>
        <span className="note">on all {zones.length} loaded domains</span>
      </div>
      {action === "add" && <RecordFields value={rec} onChange={(r) => setRec(withPriority(r))} />}
      {action === "add" && (
        <label className="row check"><input type="checkbox" checked={useMatch} onChange={(e) => setUseMatch(e.target.checked)} /> Only where a record of the same type matches (and replace it)</label>
      )}
      {(action === "delete" || useMatch) && (
        <div className="row">
          <span className="note">{action === "delete" ? "Delete records matching" : "Match"}:</span>
          <select aria-label="Match type" value={match.type} onChange={(e) => setMatch({ ...match, type: e.target.value })}>
            <option value="*">Any type</option>{RECORD_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
          <input aria-label="Match name" placeholder="@, www or *" value={match.name} onChange={(e) => setMatch({ ...match, name: e.target.value })} />
          <input aria-label="Match value" className="grow m" placeholder="value, * matches anything" value={match.content} onChange={(e) => setMatch({ ...match, content: e.target.value })} />
        </div>
      )}
      <button className="btn primary" disabled={zones.length === 0 || (action === "add" && !rec.content.trim())} onClick={() => {
        if (action === "delete") onStage(planMatching("delete", match, null, zones, records));
        else if (useMatch) onStage(planMatching("add", match, rec, zones, records));
        else {
          const r = planAdd([rec], zones, records, { atInName: true, atInContent: false, policy: DEFAULT_POLICY });
          onStage(r.changes, r.skipped);
        }
      }}>Stage</button>
    </Panel>
  );
}

export function QuickTxtPanel({ zones, records, onStage, onClose }: Base) {
  const [text, setText] = useState("");
  return (
    <Panel title="Quick TXT" onClose={onClose}>
      <label className="f" htmlFor="qtxt">TXT values, one per line (added at the root of every loaded domain unless already there)</label>
      <textarea id="qtxt" className="full m" rows={4} value={text} onChange={(e) => setText(e.target.value)} />
      <button className="btn primary" disabled={!text.trim() || zones.length === 0} onClick={() => onStage(planQuickTxt(text.split(/\r?\n/), zones, records))}>Stage TXT records</button>
    </Panel>
  );
}

export function EditSelectedPanel({ selected, onStage, onClose }: { selected: DnsRecord[]; onStage: Stage; onClose: () => void }) {
  const [content, setContent] = useState("");
  const [ttl, setTtl] = useState("");
  const [proxied, setProxied] = useState("");
  const [priority, setPriority] = useState("");
  const patch: Parameters<typeof planEdit>[1] = {};
  if (content.trim()) patch.content = content.trim();
  if (ttl) patch.ttl = Number(ttl);
  if (proxied) patch.proxied = proxied === "on";
  if (priority !== "") patch.priority = Number(priority);
  return (
    <Panel title="Edit selected" onClose={onClose}>
      <p className="note">Set new values for the {selected.length} selected records. Leave a field empty to keep it.</p>
      <div className="row">
        <input aria-label="New content" className="grow m" placeholder="new content" value={content} onChange={(e) => setContent(e.target.value)} />
        <select aria-label="New TTL" value={ttl} onChange={(e) => setTtl(e.target.value)}>
          <option value="">TTL: keep</option>{TTLS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select aria-label="New proxied" value={proxied} onChange={(e) => setProxied(e.target.value)}>
          <option value="">Proxy: keep</option><option value="on">Proxied</option><option value="off">DNS only</option>
        </select>
        <input aria-label="New priority" className="w-num" type="number" placeholder="priority" value={priority} onChange={(e) => setPriority(e.target.value)} />
      </div>
      <button className="btn primary" disabled={selected.length === 0 || Object.keys(patch).length === 0} onClick={() => onStage(planEdit(selected, patch))}>Stage edits</button>
    </Panel>
  );
}

export function FindReplacePanel({ records, onStage, onClose, onSelect }: { records: DnsRecord[]; onStage: Stage; onClose: () => void; onSelect: (ids: string[]) => void }) {
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const hits = find ? records.filter((r) => r.content.includes(find)) : [];
  return (
    <Panel title="Find and replace in content" onClose={onClose}>
      <div className="row">
        <input aria-label="Find" className="grow m" placeholder="e.g. old IP" value={find} onChange={(e) => setFind(e.target.value)} />
        <input aria-label="Replace with" className="grow m" placeholder="e.g. new IP" value={replace} onChange={(e) => setReplace(e.target.value)} />
      </div>
      <p className="note">{find ? `${hits.length} records contain it (searching the records shown).` : "Matches are case-sensitive."}</p>
      <button className="btn primary" disabled={hits.length === 0} onClick={() => { onSelect(hits.map((r) => r.id)); onStage(planFindReplace(hits, find, replace)); }}>
        Select and stage {hits.length}
      </button>
    </Panel>
  );
}

export function ImportCsvPanel({ zones, allZones, records, onStage, onClose }: Base & { allZones: Zone[] }) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [hasHeader, setHasHeader] = useState(true);
  const [map, setMap] = useState<Record<CsvField, number> | null>(null);
  const [error, setError] = useState("");
  const byName = new Map(allZones.map((z) => [z.name, z]));

  async function read(file: File) {
    setError("");
    const parsed = parseCsv(await file.text());
    if (parsed.length === 0) return setError("The file is empty.");
    setRows(parsed);
    const guess = guessMapping(parsed[0]!);
    setMap(guess.domain >= 0 ? guess : { domain: 0, type: 1, name: 2, content: 3, ttl: 4, priority: 5, proxied: 6 });
  }
  const data = rows ? (hasHeader ? rows.slice(1) : rows) : [];
  const col = (d: string[], f: CsvField) => (map && map[f] >= 0 ? (d[map[f]] ?? "").trim() : "");
  const parsed = data.map((d) => ({ domain: col(d, "domain").toLowerCase(), rec: withPriority({
    type: col(d, "type").toUpperCase() || "A", name: col(d, "name") || "@", content: col(d, "content"),
    ttl: Number(col(d, "ttl")) || 1, priority: col(d, "priority") ? Number(col(d, "priority")) : undefined, proxied: /^(true|yes|1|on|proxied)$/i.test(col(d, "proxied")),
  }) }));
  const unknown = parsed.filter((p) => !byName.has(p.domain));
  const loadedIds = new Set(zones.map((z) => z.id));

  return (
    <Panel title="Import CSV" onClose={onClose}>
      <input type="file" aria-label="CSV file" accept=".csv,.txt,text/csv" onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
      {error && <p className="alert">{error}</p>}
      {rows && map && (
        <>
          <label className="row check"><input type="checkbox" checked={hasHeader} onChange={(e) => setHasHeader(e.target.checked)} /> First row is a header</label>
          <div className="row">
            {CSV_FIELDS.map((f) => (
              <label key={f} className="row">{f}
                <select aria-label={`Column for ${f}`} value={map[f]} onChange={(e) => setMap({ ...map, [f]: Number(e.target.value) })}>
                  <option value={-1}>(none)</option>
                  {rows[0]!.map((h, i) => <option key={i} value={i}>{hasHeader ? h : `Column ${i + 1}`}</option>)}
                </select>
              </label>
            ))}
          </div>
          <div className="tablewrap">
            <table aria-label="Import preview">
              <thead><tr><th>Domain</th><th>Type</th><th>Name</th><th>Content</th><th>TTL</th><th>Priority</th><th>Proxied</th><th>Note</th></tr></thead>
              <tbody>
                {parsed.slice(0, 8).map((p, i) => (
                  <tr key={i}><td>{p.domain}</td><td>{p.rec.type}</td><td>{p.rec.name}</td><td className="m">{p.rec.content}</td><td>{p.rec.ttl}</td><td>{p.rec.priority ?? ""}</td><td>{String(p.rec.proxied)}</td>
                    <td className="note">{byName.has(p.domain) ? "" : "not in your domains; skipped"}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="note">{data.length} rows · {unknown.length} for domains not in your account (skipped). Records already present are skipped if that domain's records are loaded.</p>
          <button className="btn primary" disabled={data.length === unknown.length} onClick={() => {
            const changes: Change[] = [];
            const skipped: Skip[] = unknown.map((u) => ({ domain: u.domain, label: `${u.rec.type} ${u.rec.name} ${u.rec.content}`, reason: "domain not in your account" }));
            for (const p of parsed) {
              const z = byName.get(p.domain);
              if (!z || !p.rec.content) continue;
              const r = planAdd([p.rec], [z], loadedIds.has(z.id) ? records : [], { atInName: true, atInContent: false, policy: { ...DEFAULT_POLICY, A: "alongside", AAAA: "alongside", CNAME: "alongside" } });
              changes.push(...r.changes.filter((c) => c.kind === "create"));
              skipped.push(...r.skipped);
            }
            onStage(changes, skipped);
          }}>Stage {data.length - unknown.length} creates</button>
        </>
      )}
    </Panel>
  );
}

export function DmarcPanel({ zones, records, onStage, onClose }: Base) {
  const [o, setO] = useState<DmarcOptions>({ policy: "none", subdomainPolicy: "", pct: 100, rua: "", ruf: "", adkim: "r", aspf: "r", keepReports: true });
  const [existing, setExisting] = useState<"replace" | "skip">("replace");
  const set = <K extends keyof DmarcOptions>(k: K, v: DmarcOptions[K]) => setO({ ...o, [k]: v });
  return (
    <Panel title="DMARC" onClose={onClose}>
      <p className="note">Sets the DMARC record (TXT at _dmarc.&lt;domain&gt;) on the {zones.length} loaded domains. Start with "none" to collect reports before enforcing.</p>
      <div className="row">
        <label className="row">Policy
          <select aria-label="Policy" value={o.policy} onChange={(e) => set("policy", e.target.value as DmarcPolicy)}>
            <option value="none">none (monitor only)</option><option value="quarantine">quarantine (send to spam)</option><option value="reject">reject (block)</option>
          </select>
        </label>
        <label className="row">Subdomains
          <select aria-label="Subdomain policy" value={o.subdomainPolicy} onChange={(e) => set("subdomainPolicy", e.target.value as DmarcPolicy | "")}>
            <option value="">same as policy</option><option value="none">none</option><option value="quarantine">quarantine</option><option value="reject">reject</option>
          </select>
        </label>
        <label className="row">Apply to
          <input aria-label="Percentage" className="w-num" type="number" min={1} max={100} value={o.pct} onChange={(e) => set("pct", Math.min(100, Math.max(1, Number(e.target.value) || 100)))} />%
        </label>
      </div>
      <label className="f" htmlFor="dm-rua">Aggregate reports to (comma separated; {"{domain}"} becomes each domain)</label>
      <input id="dm-rua" className="full m" placeholder="dmarc@{domain}" value={o.rua} onChange={(e) => set("rua", e.target.value)} />
      <label className="f" htmlFor="dm-ruf">Failure reports to (optional)</label>
      <input id="dm-ruf" className="full m" value={o.ruf} onChange={(e) => set("ruf", e.target.value)} />
      <div className="row">
        <label className="row">DKIM alignment
          <select aria-label="DKIM alignment" value={o.adkim} onChange={(e) => set("adkim", e.target.value as "r" | "s")}><option value="r">relaxed</option><option value="s">strict</option></select>
        </label>
        <label className="row">SPF alignment
          <select aria-label="SPF alignment" value={o.aspf} onChange={(e) => set("aspf", e.target.value as "r" | "s")}><option value="r">relaxed</option><option value="s">strict</option></select>
        </label>
        <label className="row">If a domain already has DMARC
          <select aria-label="Existing DMARC" value={existing} onChange={(e) => setExisting(e.target.value as "replace" | "skip")}><option value="replace">Replace it</option><option value="skip">Leave it</option></select>
        </label>
      </div>
      <label className="row check"><input type="checkbox" checked={!!o.keepReports} onChange={(e) => set("keepReports", e.target.checked)} /> Keep existing report addresses (e.g. Cloudflare DMARC Management) when replacing</label>
      {zones[0] && <p className="note">Record for {zones[0].name}: <code className="m">{dmarcValue(o, zones[0].name)}</code></p>}
      <button className="btn primary" disabled={zones.length === 0} onClick={() => { const r = planDmarc(o, zones, records, existing); onStage(r.changes, r.skipped); }}>
        Stage DMARC for {zones.length} domains
      </button>
    </Panel>
  );
}
