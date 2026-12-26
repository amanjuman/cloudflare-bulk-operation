import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DnsTab } from "./DnsTab";

const A1 = { id: "0123456789abcdef0123456789abcdef", name: "Main", type: "standard" };
const creds = { kind: "token" as const, token: "tok" };
const Z1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const Z2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const zone = (id: string, name: string) => ({ id, name, status: "active", plan: { name: "Free" }, name_servers: [], account: A1, created_on: "" });
const rec = (id: string, type: string, name: string, content: string, extra = {}) => ({ id, type, name, content, ttl: 1, proxied: false, proxiable: type !== "TXT" && type !== "MX", ...extra });
const RECORDS: Record<string, unknown[]> = {
  [Z1]: [rec("r1", "A", "a.com", "192.0.2.1"), rec("r2", "TXT", "a.com", "hello")],
  [Z2]: [rec("r3", "A", "b.net", "192.0.2.1"), rec("r4", "MX", "b.net", "mx.b.net", { priority: 10 })],
};
const ok = (result: unknown, n?: number) => Response.json({ success: true, errors: [], messages: [], result, result_info: n === undefined ? undefined : { page: 1, per_page: 100, count: n, total_count: n } });

function cloudflare(failOn = "") {
  const writes: string[] = [];
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path.startsWith("/api/zones?")) return ok([zone(Z1, "a.com"), zone(Z2, "b.net")], 2);
    if (path.startsWith("/api/dns_lookup?")) return ok({ status: 0, answers: path.includes("type=A") ? ["192.0.2.9"] : [] });
    const m = /\/api\/zones\/(\w+)\/dns_records\?/.exec(path);
    if (m && method === "GET") return ok(RECORDS[m[1]!], RECORDS[m[1]!]!.length);
    writes.push(`${method} ${path.replace(/\?.*/, "")} ${init?.body ?? ""}`.trim());
    if (failOn && path.includes(failOn)) return Response.json({ success: false, errors: [{ code: 81058, message: "An identical record already exists." }], messages: [], result: null }, { status: 400 });
    return ok({ id: "new" });
  });
  vi.stubGlobal("fetch", f);
  return writes;
}

async function loadBoth() {
  const user = userEvent.setup();
  render(<DnsTab accounts={[A1]} credentials={creds} />);
  await screen.findByText("a.com");
  await user.click(screen.getAllByRole("checkbox", { name: "Select all shown" })[0]!);
  await user.click(screen.getByRole("button", { name: "Load records (2)" }));
  await screen.findByRole("checkbox", { name: "Select b.net MX b.net mx.b.net" });
  return user;
}

afterEach(() => vi.unstubAllGlobals());

describe("DnsTab", () => {
  it("adds a record across domains: preview shows create, replace (old → new) and skips, then applies in order", async () => {
    const writes = cloudflare();
    const user = await loadBoth();
    await user.click(screen.getByRole("button", { name: "Add records" }));
    const panel = screen.getByRole("region", { name: "Add records" });
    await user.clear(within(panel).getByLabelText("Content 1"));
    await user.type(within(panel).getByLabelText("Content 1"), "203.0.113.7");
    await user.click(within(panel).getByRole("button", { name: "+ Row" }));
    await user.selectOptions(within(panel).getByLabelText("Type 2"), "TXT");
    await user.type(within(panel).getByLabelText("Content 2"), "hello");
    await user.click(within(panel).getByRole("button", { name: /Stage 2 records × 2 domains/ }));
    expect(screen.getByRole("button", { name: "Pending changes (3)" })).toBeInTheDocument();
    expect(writes).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Preview and apply" }));
    expect(within(screen.getByRole("table", { name: "Preview update" })).getAllByText("content: 192.0.2.1 → 203.0.113.7; proxied: false → true")).toHaveLength(2);
    expect(within(screen.getByRole("table", { name: "Preview create" })).getByText("TXT b.net")).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Preview skipped" })).getByText("skip, already exists")).toBeInTheDocument();
    expect(writes).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Apply 3 changes" }));
    expect(await screen.findByText(/Finished: 3 of 3 · 3 done · 0 failed/)).toBeInTheDocument();
    expect(writes).toEqual([
      `PATCH /api/zones/${Z1}/dns_records/r1 {"type":"A","content":"203.0.113.7","ttl":1,"proxied":true}`,
      `PATCH /api/zones/${Z2}/dns_records/r3 {"type":"A","content":"203.0.113.7","ttl":1,"proxied":true}`,
      `POST /api/zones/${Z2}/dns_records {"type":"TXT","name":"b.net","content":"hello","ttl":1}`,
    ]);
    expect(screen.getByText("Updated: 2 · Created: 1")).toBeInTheDocument();
  });

  it("copies from the DNS page with only one domain loaded: selected records only, targets pasted, straight to the preview", async () => {
    const writes = cloudflare();
    const user = userEvent.setup();
    render(<DnsTab accounts={[A1]} credentials={creds} />);
    await user.click(await screen.findByRole("checkbox", { name: "Select a.com" }));
    await user.click(screen.getByRole("button", { name: "Load records (1)" }));
    await user.click(await screen.findByRole("checkbox", { name: "Select a.com TXT a.com hello" }));
    await user.click(screen.getByRole("button", { name: "Copy to other domains" }));
    const panel = screen.getByRole("region", { name: "Copy DNS to other domains" });
    expect(within(panel).getByLabelText("Copy from")).toHaveValue("a.com");
    expect(within(panel).getByRole("checkbox", { name: "Copy A @" })).not.toBeChecked();
    expect(within(panel).getByRole("checkbox", { name: "Copy TXT @" })).toBeChecked();
    const content = within(panel).getByLabelText("Content TXT @");
    await user.clear(content);
    await user.type(content, "site={{domain}");
    await user.type(within(panel).getByLabelText("Copy to (one domain per line)"), "b.net");
    await user.click(within(panel).getByRole("button", { name: "Review changes for 1 domain" }));
    expect(await screen.findByRole("heading", { name: "Preview DNS changes" })).toBeInTheDocument();
    expect(writes).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Apply 1 change" }));
    expect(await screen.findByText(/Finished: 1 of 1/)).toBeInTheDocument();
    expect(writes).toEqual([`POST /api/zones/${Z2}/dns_records {"type":"TXT","name":"b.net","content":"site=b.net","ttl":1}`]);
  });

  it("Copy DNS page: one form - pick the source, see its records, paste targets, review, apply", async () => {
    const writes = cloudflare();
    const user = userEvent.setup();
    render(<DnsTab accounts={[A1]} credentials={creds} mode="clone" />);
    const panel = await screen.findByRole("region", { name: "Copy DNS to other domains" });
    await user.type(within(panel).getByLabelText("Copy from"), "a.com");
    await user.click(await within(panel).findByRole("checkbox", { name: "Copy A @" }));
    await user.type(within(panel).getByLabelText("Copy to (one domain per line)"), "B.net{Enter}nope.org{Enter}a.com");
    expect(within(panel).getByText(/Not in this Cloudflare account, left out: nope.org/)).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Review changes for 1 domain" }));
    expect(await screen.findByRole("heading", { name: "Preview DNS changes" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Copy to (one domain per line)")).toHaveValue("B.net\nnope.org\na.com");
    await user.click(screen.getByRole("button", { name: "Preview and apply" }));
    await user.click(screen.getByRole("button", { name: "Apply 1 change" }));
    expect(await screen.findByText(/Finished: 1 of 1/)).toBeInTheDocument();
    expect(writes).toEqual([`POST /api/zones/${Z2}/dns_records {"type":"TXT","name":"b.net","content":"hello","ttl":1}`]);
  });

  it("in TXT & SPF check mode, lists problems after loading and fixes the ticked ones after a preview", async () => {
    const writes = cloudflare();
    const user = userEvent.setup();
    render(<DnsTab accounts={[A1]} credentials={creds} mode="txtcheck" />);
    await screen.findByText("a.com");
    await user.click(screen.getAllByRole("checkbox", { name: "Select all shown" })[0]!);
    await user.click(screen.getByRole("button", { name: "Check these domains (2)" }));
    const panel = await screen.findByRole("region", { name: "TXT & SPF check" });
    expect(within(panel).getByText("Not in quotes")).toBeInTheDocument();
    expect(within(panel).getByText('"hello"')).toBeInTheDocument();
    expect(await within(panel).findByText("No DMARC record")).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Stage 1 fix" }));
    await user.click(screen.getByRole("button", { name: "Preview and apply" }));
    await user.click(screen.getByRole("button", { name: "Apply 1 change" }));
    expect(await screen.findByText(/Finished: 1 of 1/)).toBeInTheDocument();
    expect(writes).toEqual([`PATCH /api/zones/${Z1}/dns_records/r2 {"type":"TXT","content":"\\"hello\\""}`]);
  });

  it("edits selected records, and shows a forced failure with Cloudflare's reason", async () => {
    const writes = cloudflare("/r3");
    const user = await loadBoth();
    await user.type(screen.getByPlaceholderText("Search records"), "192.0.2.1");
    await user.click(screen.getByRole("checkbox", { name: "Select all shown" }));
    await user.click(screen.getByRole("button", { name: "Edit selected (2)" }));
    await user.selectOptions(screen.getByLabelText("New TTL"), "300");
    await user.click(screen.getByRole("button", { name: "Stage edits" }));
    await user.click(screen.getByRole("button", { name: "Preview and apply" }));
    await user.click(screen.getByRole("button", { name: "Apply 2 changes" }));
    expect(await screen.findByText(/1 done · 1 failed/)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Failures" })).toHaveTextContent("An identical record already exists.");
    expect(writes).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Retry failed" })).toBeInTheDocument();
  });

  it("stages deletes of selected records and lets one be removed from the pending list", async () => {
    const writes = cloudflare();
    const user = await loadBoth();
    await user.click(screen.getByRole("checkbox", { name: "Select a.com TXT a.com hello" }));
    await user.click(screen.getByRole("checkbox", { name: "Select b.net MX b.net mx.b.net" }));
    await user.click(screen.getByRole("button", { name: "Delete selected (2)" }));
    await user.click(screen.getByRole("button", { name: "Pending changes (2)" }));
    await user.click(within(screen.getByRole("dialog", { name: "Pending changes" })).getByRole("button", { name: "Remove Delete MX b.net" }));
    await user.click(within(screen.getByRole("dialog", { name: "Pending changes" })).getByRole("button", { name: "Preview and apply" }));
    await user.click(screen.getByRole("button", { name: "Apply 1 change" }));
    await screen.findByText(/Finished: 1 of 1/);
    expect(writes).toEqual([`DELETE /api/zones/${Z1}/dns_records/r2`]);
  });

  it("quick TXT skips domains that already have the value", async () => {
    cloudflare();
    const user = await loadBoth();
    await user.click(screen.getByRole("button", { name: "Quick TXT" }));
    await user.type(screen.getByLabelText(/TXT values/), "hello");
    await user.click(screen.getByRole("button", { name: "Stage TXT records" }));
    expect(screen.getByRole("button", { name: "Pending changes (1)" })).toBeInTheDocument();
  });

  it("finds and replaces content, selecting the matches", async () => {
    cloudflare();
    const user = await loadBoth();
    await user.click(screen.getByRole("button", { name: "Find and replace" }));
    await user.type(screen.getByLabelText("Find"), "192.0.2.1");
    await user.type(screen.getByLabelText("Replace with"), "198.51.100.1");
    await user.click(screen.getByRole("button", { name: "Select and stage 2" }));
    expect(screen.getByRole("button", { name: "Pending changes (2)" })).toBeInTheDocument();
    expect(screen.getByText(/2 selected/)).toBeInTheDocument();
  });

  it("edits a record in its own row and shows the new value there", async () => {
    cloudflare();
    const user = await loadBoth();
    const row = screen.getByRole("checkbox", { name: "Select a.com A a.com 192.0.2.1" }).closest("tr")!;
    await user.click(within(row).getByRole("button", { name: "Edit A a.com" }));
    const content = within(row).getByLabelText("Content");
    await user.clear(content);
    await user.type(content, "192.0.2.50");
    await user.clear(within(row).getByLabelText("TTL"));
    await user.type(within(row).getByLabelText("TTL"), "300{Enter}");
    expect(screen.getByRole("button", { name: "Pending changes (1)" })).toBeInTheDocument();
    expect(within(row).queryByLabelText("Content")).not.toBeInTheDocument();
    const cell = within(row).getByText("192.0.2.50").closest("td")!;
    expect(cell).toHaveClass("edited");
    expect(cell).toHaveAttribute("title", "Was: 192.0.2.1");
    expect(within(row).getByText("300").closest("td")).toHaveClass("edited");
  });

  it("opens the row editor on double-click with that field focused", async () => {
    cloudflare();
    const user = await loadBoth();
    const row = screen.getByRole("checkbox", { name: "Select a.com A a.com 192.0.2.1" }).closest("tr")!;
    await user.dblClick(within(row).getByText("192.0.2.1"));
    expect(within(row).getByLabelText("Content")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(within(row).queryByLabelText("Content")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pending changes (0)" })).toBeInTheDocument();
  });

  it("stages nothing when the row is saved unchanged, and refuses a bad TTL", async () => {
    cloudflare();
    const user = await loadBoth();
    const row = screen.getByRole("checkbox", { name: "Select a.com A a.com 192.0.2.1" }).closest("tr")!;
    await user.click(within(row).getByRole("button", { name: "Edit A a.com" }));
    await user.clear(within(row).getByLabelText("TTL"));
    await user.type(within(row).getByLabelText("TTL"), "soon");
    await user.click(within(row).getByRole("button", { name: "Save" }));
    expect(within(row).getByRole("alert")).toHaveTextContent("TTL must be Auto or a number of seconds");
    await user.clear(within(row).getByLabelText("TTL"));
    await user.type(within(row).getByLabelText("TTL"), "Auto");
    await user.click(within(row).getByRole("button", { name: "Save" }));
    expect(within(row).queryByLabelText("TTL")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pending changes (0)" })).toBeInTheDocument();
  });

  it("imports records from a CSV file, skipping unknown domains", async () => {
    cloudflare();
    const user = await loadBoth();
    await user.click(screen.getByRole("button", { name: "Import CSV" }));
    const file = new File(["domain,type,name,value\na.com,TXT,@,new-token\nnot-mine.org,A,@,192.0.2.1\n"], "r.csv", { type: "text/csv" });
    await user.upload(screen.getByLabelText("CSV file"), file);
    expect(await screen.findByText(/1 for domains not in your account/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Stage 1 creates" }));
    expect(screen.getByRole("button", { name: "Pending changes (1)" })).toBeInTheDocument();
  });
});

describe("loading many domains", () => {
  it("loads the domains that can be read and names the ones that could not", async () => {
    cloudflare();
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes(`${Z2}/dns_records`)
        ? Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null }, { status: 403 })
        : base(input, init)));
    const user = userEvent.setup();
    render(<DnsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("a.com");
    await user.click(screen.getAllByRole("checkbox", { name: "Select all shown" })[0]!);
    await user.click(screen.getByRole("button", { name: "Load records (2)" }));
    expect(await screen.findByRole("checkbox", { name: "Select a.com A a.com 192.0.2.1" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load 1 domain: b.net (Authentication error)");
  });
});

describe("after loading", () => {
  it("folds the domain picker away so the records are in view, and can reopen it", async () => {
    cloudflare();
    const user = await loadBoth();
    expect(screen.queryByPlaceholderText("Search domains to pick")).not.toBeInTheDocument();
    expect(screen.getByText("2 domains loaded")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Change domains" }));
    expect(screen.getByPlaceholderText("Search domains to pick")).toBeInTheDocument();
  });
});

describe("DMARC page", () => {
  it("shows only DMARC records, names domains without one, and opens the DMARC form", async () => {
    cloudflare();
    const user = userEvent.setup();
    render(<DnsTab accounts={[A1]} credentials={creds} mode="dmarc" />);
    expect(screen.getByRole("heading", { name: "DMARC" })).toBeInTheDocument();
    await screen.findByText("a.com");
    await user.click(screen.getAllByRole("checkbox", { name: "Select all shown" })[0]!);
    await user.click(screen.getByRole("button", { name: "Load DMARC (2)" }));
    expect(await screen.findByRole("region", { name: "DMARC" })).toBeInTheDocument();
    expect(screen.getByText("No DMARC record yet: a.com, b.net")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Select a.com A a.com 192.0.2.1" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Quick TXT" })).not.toBeInTheDocument();
  });
});

describe("DMARC", () => {
  it("sets a DMARC record on every loaded domain after a preview", async () => {
    const writes = cloudflare();
    const user = await loadBoth();
    await user.click(screen.getByRole("button", { name: "DMARC" }));
    const panel = screen.getByRole("region", { name: "DMARC" });
    await user.selectOptions(within(panel).getByLabelText("Policy"), "reject");
    await user.type(within(panel).getByLabelText(/Aggregate reports to/), "dmarc@{{domain}");
    expect(within(panel).getByText("v=DMARC1; p=reject; rua=mailto:dmarc@a.com")).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Stage DMARC for 2 domains" }));
    await user.click(screen.getByRole("button", { name: "Preview and apply" }));
    await user.click(screen.getByRole("button", { name: "Apply 2 changes" }));
    await screen.findByText(/Finished: 2 of 2/);
    expect(writes).toEqual([
      `POST /api/zones/${Z1}/dns_records {"type":"TXT","name":"_dmarc.a.com","content":"v=DMARC1; p=reject; rua=mailto:dmarc@a.com","ttl":1}`,
      `POST /api/zones/${Z2}/dns_records {"type":"TXT","name":"_dmarc.b.net","content":"v=DMARC1; p=reject; rua=mailto:dmarc@b.net","ttl":1}`,
    ]);
  });
});

describe("docked pending card", () => {
  it("lists staged changes beside the records and opens the preview from there", async () => {
    cloudflare();
    const user = await loadBoth();
    expect(screen.queryByRole("complementary", { name: "Pending summary" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Select a.com TXT a.com hello" }));
    await user.click(screen.getByRole("button", { name: "Delete selected (1)" }));
    const card = screen.getByRole("complementary", { name: "Pending summary" });
    expect(within(card).getByText("a.com")).toBeInTheDocument();
    expect(within(card).getByText("TXT a.com · hello")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Review & apply 1 change" }));
    expect(screen.getByRole("heading", { name: "Preview DNS changes" })).toBeInTheDocument();
  });
});

describe("defaults", () => {
  it("starts new A/AAAA/CNAME rows proxied, like Cloudflare's dashboard, so replacing a record does not turn its proxy off unasked", async () => {
    cloudflare();
    const user = await loadBoth();
    await user.click(screen.getByRole("button", { name: "Add records" }));
    expect(screen.getByLabelText("Proxied 1")).toBeChecked();
  });
});

describe("keyboard", () => {
  it("Esc closes the pending changes drawer", async () => {
    cloudflare();
    const user = await loadBoth();
    await user.click(screen.getByRole("button", { name: "Pending changes (0)" }));
    expect(screen.getByRole("dialog", { name: "Pending changes" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Pending changes" })).not.toBeInTheDocument();
  });

  it("Esc closes the select-from-list dialog", async () => {
    cloudflare();
    const user = userEvent.setup();
    render(<DnsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("a.com");
    await user.click(screen.getByRole("button", { name: "Select from list" }));
    expect(screen.getByRole("dialog", { name: "Select from list" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Select from list" })).not.toBeInTheDocument();
  });
});
