import { useMemo, useRef, useState } from "react";
import { acceptDnsScan, addDomain, nameserverGroups, parseDomainList, triggerDnsScan, usualPair, type Sleep } from "../lib/addDomains";
import { ApiError, type Account } from "../lib/api";
import type { Credentials } from "../lib/credentials";
import { downloadText, toCsv } from "../lib/csv";
import { copyText, useFlash } from "../lib/useFlash";
import { FlashMessage } from "./FlashMessage";

type Props = {
  accounts: Account[];
  credentials: Credentials;
  /** Names already loaded in the Domains tab; they are skipped instead of sent. */
  existing: Set<string>;
  /** Domains already in Cloudflare, to tell which nameserver pair each account usually gets. */
  known?: { accountId: string; nameservers: string[] }[];
  onClose: () => void;
  sleep?: Sleep;
};

type Row = {
  name: string;
  result: "waiting" | "adding" | "added" | "already exists" | "failed" | "stopped";
  error?: string;
  nameservers: string[];
  dns: string;
};

const PILL: Record<Row["result"], string> = {
  waiting: "info", adding: "info", added: "ok", "already exists": "warnp", failed: "bad", stopped: "info",
};
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function AddDomains({ accounts, credentials, existing, known = [], onClose, sleep }: Props) {
  const [text, setText] = useState("");
  const [accountId, setAccountId] = useState(accounts[0]!.id);
  const [scan, setScan] = useState(true);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [running, setRunning] = useState(false);
  const stop = useRef(false);
  const { flash, show, done } = useFlash();

  const parsed = useMemo(() => parseDomainList(text, existing), [text, existing]);
  const toAdd = parsed.entries.filter((e) => !e.exists);
  const skipped = parsed.entries.length - toAdd.length;
  const account = accounts.find((a) => a.id === accountId)!;
  const usual = useMemo(() => usualPair(known, accountId), [known, accountId]);

  const summary = [
    `${toAdd.length} to add`,
    skipped && `${skipped} already in Cloudflare (skipped)`,
    parsed.invalid.length && `${parsed.invalid.length} invalid (${plural(new Set(parsed.invalid.map((i) => i.line)).size, "line").replace(/^\d+ /, "")} ${[...new Set(parsed.invalid.map((i) => i.line))].join(", ")})`,
    parsed.duplicates && plural(parsed.duplicates, "duplicate"),
  ]
    .filter(Boolean)
    .join(" · ");

  async function run() {
    const list: Row[] = [
      ...toAdd.map((e) => ({ name: e.name, result: "waiting" as const, nameservers: [], dns: scan ? "waiting" : "—" })),
      ...parsed.entries.filter((e) => e.exists).map((e) => ({ name: e.name, result: "already exists" as const, nameservers: [], dns: "—" })),
    ];
    const update = (i: number, patch: Partial<Row>) => {
      list[i] = { ...list[i]!, ...patch };
      setRows([...list]);
    };
    stop.current = false;
    setRunning(true);
    setRows([...list]);

    const zones: [number, string][] = [];
    for (let i = 0; i < toAdd.length; i++) {
      if (stop.current) {
        update(i, { result: "stopped", dns: "—" });
        continue;
      }
      update(i, { result: "adding" });
      const r = await addDomain(accountId, list[i]!.name, credentials, sleep);
      if (r.result === "added") {
        update(i, { result: "added", nameservers: r.nameservers });
        zones.push([i, r.zoneId]);
        if (scan) {
          try {
            await triggerDnsScan(r.zoneId, credentials, sleep);
            update(i, { dns: "scan started" });
          } catch (err) {
            update(i, { dns: `failed: ${err instanceof ApiError ? err.cloudflareMessage : String(err)}` });
          }
        }
      } else {
        update(i, { result: r.result === "exists" ? "already exists" : "failed", error: r.error, dns: "—" });
      }
    }
    if (scan) {
      for (const [i, zoneId] of zones) {
        if (list[i]!.dns.startsWith("failed")) continue;
        if (stop.current) {
          update(i, { dns: "stopped" });
          continue;
        }
        update(i, { dns: "scanning…" });
        try {
          const { imported } = await acceptDnsScan(zoneId, credentials, sleep);
          update(i, { dns: imported === 0 ? "none found" : `${plural(imported, "record")} imported` });
        } catch (err) {
          update(i, { dns: `failed: ${err instanceof ApiError ? err.cloudflareMessage : String(err)}` });
        }
      }
    }
    setRunning(false);
  }

  if (rows) {
    const added = rows.filter((r) => r.result === "added");
    const groups = nameserverGroups(added, usual?.pair);
    const oddOnes = new Set(groups.filter((g) => !g.usual).flatMap((g) => g.domains));
    const tableText = rows.map((r) => [r.name, r.error ? `${r.result}: ${r.error}` : r.result, r.nameservers[0] ?? "", r.nameservers[1] ?? "", r.dns].join("\t"));
    const nsOnly = added.map((r) => [r.name, ...r.nameservers].join("\t")).join("\n");
    const count = (k: Row["result"]) => rows.filter((r) => r.result === k).length;
    /** Nameservers are final once every domain is added; DNS import may still be running. */
    const addingNow = rows.some((r) => r.result === "waiting" || r.result === "adding");

    return (
      <main>
        <h1>Add domains</h1>
        <p className="sub">
          {addingNow
            ? `Adding domains… ${rows.filter((r) => r.result !== "waiting" && r.result !== "adding").length} of ${rows.length} done.`
            : running
            ? `Domains added. Importing DNS records… ${added.filter((r) => /imported|none found|failed|stopped/.test(r.dns)).length} of ${added.length} done.`
            : `Done: ${count("added")} added · ${count("already exists")} already existed · ${count("failed")} failed${count("stopped") ? ` · ${count("stopped")} stopped` : ""}.`}{" "}
          Next, set these nameservers at each domain's registrar.
        </p>
        {!addingNow && added.length > 0 && <NameserverGroups groups={groups} known={!!usual} show={show} done={done} />}
        <div className="row toolbar">
          {running && <button className="btn danger" onClick={() => (stop.current = true)}>Stop</button>}
          <button className={`btn${done("table") ? " done" : ""}`} disabled={addingNow} onClick={async () =>
            (await copyText(["domain\tresult\tnameserver 1\tnameserver 2\tdns import", ...tableText].join("\n")))
              ? show("table", `Copied the table (${plural(rows.length, "row")}).`)
              : show("table", "Could not copy: your browser blocked the clipboard.", false)}>
            {done("table") ? "✓ Copied" : "Copy table"}
          </button>
          <button className={`btn${done("ns") ? " done" : ""}`} disabled={addingNow || added.length === 0} onClick={async () =>
            (await copyText(nsOnly))
              ? show("ns", `Copied nameservers for ${plural(added.length, "domain")}.`)
              : show("ns", "Could not copy: your browser blocked the clipboard.", false)}>
            {done("ns") ? "✓ Copied" : "Copy nameservers only"}
          </button>
          <button className={`btn${done("csv") ? " done" : ""}`} disabled={addingNow} onClick={() => {
            downloadText(
              `cfbm-added-domains-${new Date().toISOString().slice(0, 10)}.csv`,
              toCsv(["domain", "result", "nameserver 1", "nameserver 2", "dns import"], tableText.map((l) => l.split("\t"))),
            );
            show("csv", `Downloaded a CSV of ${plural(rows.length, "row")}.`);
          }}>
            {done("csv") ? "✓ Downloaded" : "Download CSV"}
          </button>
          <span className="grow" />
          <button className="btn primary" disabled={running} onClick={onClose}>Back to domains</button>
        </div>
        <FlashMessage flash={flash} />
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Domain</th><th>Result</th><th>Nameserver 1</th><th>Nameserver 2</th><th>DNS import</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td>{r.name}</td>
                  <td className="wrap">
                    <span className={`pill ${PILL[r.result]}`}>{r.result}</span>
                    {r.error && r.result === "failed" && <div className="note">{r.error}</div>}
                  </td>
                  <td className="m">{r.nameservers[0] ?? ""}{oddOnes.has(r.name) && !addingNow && <> <span className="pill warnp">different pair</span></>}</td>
                  <td className="m">{r.nameservers[1] ?? ""}</td>
                  <td>{r.dns}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    );
  }

  return (
    <main>
      <h1>Add domains</h1>
      <p className="sub">Paste your domains, add them to Cloudflare, then copy the nameservers to your registrar.</p>
      <div className="cols">
        <div className="panel">
          <label className="f" htmlFor="add-list">Domains, one per line</label>
          <textarea id="add-list" className="full m" rows={10} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
          <p className="note">{text.trim() ? summary : "Commas and spaces also separate names. http://, paths and www. are removed."}</p>
          {accounts.length > 1 && (
            <>
              <label className="f" htmlFor="add-account">Cloudflare account</label>
              <select id="add-account" className="full" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </>
          )}
          {usual && (
            <p className="note">
              {account.name} usually gets {usual.pair.join(" and ")} ({usual.count} of {plural(usual.of, "domain")}). Cloudflare gives new
              domains the same pair where it can; any that get a different one are pointed out after adding.
            </p>
          )}
          <label className="row check">
            <input type="checkbox" checked={scan} onChange={(e) => setScan(e.target.checked)} /> Import existing DNS records (Cloudflare's DNS scan)
          </label>
          <div className="row actions">
            <button className="btn primary" disabled={toAdd.length === 0} onClick={run}>
              {toAdd.length === 0 ? "Add domains" : `Add ${plural(toAdd.length, "domain")} to ${account.name}`}
            </button>
            <button className="btn link" onClick={onClose}>Back to domains</button>
          </div>
        </div>
        <div className="panel">
          <strong>Preview</strong>
          {parsed.entries.length === 0 ? (
            <p className="note">Nothing to add yet.</p>
          ) : (
            <table>
              <tbody>
                {parsed.entries.map((e) => (
                  <tr key={e.name}>
                    <td>{e.name}</td>
                    <td className="wrap note">{e.exists ? "Already in Cloudflare; skipped." : e.warning ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </main>
  );
}

type Flash = ReturnType<typeof useFlash>;
/** Added domains grouped by nameserver pair, so each group can be set at the registrar in one go. */
function NameserverGroups({ groups, known, show, done }: { groups: ReturnType<typeof nameserverGroups>; known: boolean; show: Flash["show"]; done: Flash["done"] }) {
  const odd = groups.filter((g) => !g.usual).reduce((n, g) => n + g.domains.length, 0);
  const copy = async (key: string, text: string, what: string) =>
    (await copyText(text)) ? show(key, `Copied ${what}.`) : show(key, "Could not copy: your browser blocked the clipboard.", false);
  return (
    <section className="panel" aria-label="Nameserver groups">
      <strong>
        {groups.length === 1
          ? `All added domains use ${groups[0]!.pair.join(" and ")}${known && !groups[0]!.usual ? ", which is not the pair your other domains use" : ""}.`
          : `${plural(odd, "domain")} got a different pair than ${known ? "your other domains" : "the rest"}.`}
      </strong>
      {groups.length > 1 && (
        <p className="note">
          Cloudflare picks the pair and cannot be told to change it. It gives a different pair mostly when a domain was added to another Cloudflare account
          before, or to avoid a clash. Set each group's pair at your registrar; Namecheap and most registrars can change nameservers for several selected
          domains at once.
        </p>
      )}
      <table>
        <thead><tr><th>Nameservers</th><th>Domains</th><th /></tr></thead>
        <tbody>
          {groups.map((g, i) => (
            <tr key={g.pair.join(" ")}>
              <td className="m">{g.pair.map((n) => <div key={n}>{n}</div>)}{!g.usual && <span className="pill warnp">different pair</span>}</td>
              <td className="wrap">{g.domains.join(", ")}</td>
              <td className="row">
                <button className={`btn${done(`gd${i}`) ? " done" : ""}`} onClick={() => void copy(`gd${i}`, g.domains.join("\n"), plural(g.domains.length, "domain name"))}>
                  {done(`gd${i}`) ? "✓ Copied" : `Copy domain names (${g.domains.length})`}
                </button>
                <button className={`btn${done(`gn${i}`) ? " done" : ""}`} onClick={() => void copy(`gn${i}`, g.pair.join("\n"), "the nameservers")}>
                  {done(`gn${i}`) ? "✓ Copied" : "Copy nameservers"}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
