import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddDomains } from "./AddDomains";

const A1 = { id: "0123456789abcdef0123456789abcdef", name: "Main", type: "standard" };
const A2 = { id: "fedcba9876543210fedcba9876543210", name: "Client", type: "standard" };
const creds = { kind: "token" as const, token: "tok" };
const ok = (result: unknown, info?: unknown) => Response.json({ success: true, errors: [], messages: [], result, result_info: info });
const fail = (status: number, code: number, message: string) =>
  Response.json({ success: false, errors: [{ code, message }], messages: [], result: null }, { status });

function cloudflare() {
  const created: string[] = [];
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === "/api/zones" && init?.method === "POST") {
      const { name } = JSON.parse(String(init.body));
      created.push(name);
      if (name === "taken.com") return fail(400, 1061, "taken.com already exists");
      const ns = name === "odd.com" ? ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"] : ["kim.ns.cloudflare.com", "rita.ns.cloudflare.com"];
      return ok({ id: `z-${name}`, name, status: "pending", name_servers: ns });
    }
    if (path.includes("/dns_scan?")) return ok([{ type: "A", name: "x", content: "192.0.2.1" }], { page: 1, per_page: 100, count: 1, total_count: 1 });
    return ok({});
  });
  vi.stubGlobal("fetch", f);
  return { f, created };
}

const setup = (props: Partial<Parameters<typeof AddDomains>[0]> = {}) => {
  const onClose = vi.fn();
  render(
    <AddDomains accounts={[A1]} credentials={creds} existing={new Set(["have.com"])} onClose={onClose} sleep={async () => {}} {...props} />,
  );
  return { user: userEvent.setup(), onClose };
};

afterEach(() => vi.unstubAllGlobals());

describe("AddDomains", () => {
  it("says which nameservers the account usually gets, and groups added domains by pair, flagging the odd ones", async () => {
    cloudflare();
    const known = [{ accountId: A1.id, nameservers: ["kim.ns.cloudflare.com", "rita.ns.cloudflare.com"] }];
    const { user } = setup({ known });
    expect(screen.getByText(/usually gets kim\.ns\.cloudflare\.com and rita\.ns\.cloudflare\.com/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Domains, one per line"), "one.com\nodd.com\ntwo.com");
    await user.click(screen.getByRole("button", { name: "Add 3 domains to Main" }));
    const groups = await screen.findByRole("region", { name: "Nameserver groups" });
    expect(within(groups).getByText(/1 domain got a different pair/)).toBeInTheDocument();
    expect(within(groups).getByText("one.com, two.com")).toBeInTheDocument();
    expect(within(groups).getByText("odd.com")).toBeInTheDocument();
    expect(within(groups).getAllByRole("button", { name: /Copy domain names/ })).toHaveLength(2);
    const odd = screen.getAllByRole("row").find((r) => within(r).queryByText("odd.com") && r.closest("table"))!;
    expect(within(odd).getByText("different pair")).toBeInTheDocument();
  });

  it("previews the tidied list and sends nothing until the add button is pressed", async () => {
    const { f } = cloudflare();
    const { user } = setup();
    await user.type(screen.getByLabelText("Domains, one per line"), "https://www.New.com/x\nhave.com\nbad_name\nnew.com");
    expect(screen.getByText("1 to add · 1 already in Cloudflare (skipped) · 1 invalid (line 3) · 1 duplicate")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add 1 domain to Main" })).toBeEnabled();
    expect(f).not.toHaveBeenCalled();
  });

  it("counts a line with several invalid names once", async () => {
    cloudflare();
    const { user } = setup();
    await user.type(screen.getByLabelText("Domains, one per line"), "ok.com\nnot a_domain\nbad_one");
    expect(screen.getByText("1 to add · 3 invalid (lines 2, 3)")).toBeInTheDocument();
  });

  it("adds each domain, shows nameservers live, and imports DNS afterwards", async () => {
    const { created } = cloudflare();
    const { user } = setup();
    await user.type(screen.getByLabelText("Domains, one per line"), "one.com\ntwo.com\ntaken.com");
    await user.click(screen.getByRole("button", { name: "Add 3 domains to Main" }));
    expect(await screen.findByText(/Done:/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText("1 record imported")).toHaveLength(2));
    expect(created).toEqual(["one.com", "two.com", "taken.com"]);
    const row = (d: string) => screen.getByRole("cell", { name: d }).closest("tr")!;
    expect(within(row("one.com")).getByText("added")).toBeInTheDocument();
    expect(within(row("one.com")).getByText("kim.ns.cloudflare.com")).toBeInTheDocument();
    expect(within(row("taken.com")).getByText("already exists")).toBeInTheDocument();
    expect(screen.getByText(/All added domains use/)).toHaveTextContent("kim.ns.cloudflare.com and rita.ns.cloudflare.com");
    expect(screen.getByText(/Done: 2 added · 1 already existed · 0 failed/)).toBeInTheDocument();
  });

  it("starts each DNS scan right after its domain is created", async () => {
    const { f } = cloudflare();
    const { user } = setup();
    await user.type(screen.getByLabelText("Domains, one per line"), "one.com\ntwo.com");
    await user.click(screen.getByRole("button", { name: "Add 2 domains to Main" }));
    await screen.findByText(/Done:/);
    const order = f.mock.calls.map(([p, i]) => `${i?.method} ${String(p).replace(/\?.*/, "")}`).slice(0, 4);
    expect(order).toEqual(["POST /api/zones", "POST /api/zones/z-one.com/dns_scan", "POST /api/zones", "POST /api/zones/z-two.com/dns_scan"]);
  });

  it("lets you copy nameservers while DNS import is still running", async () => {
    cloudflare();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { user } = setup({ sleep: () => gate });
    await user.type(screen.getByLabelText("Domains, one per line"), "one.com");
    await user.click(screen.getByRole("button", { name: "Add 1 domain to Main" }));
    expect(await screen.findByText(/Importing DNS records/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy nameservers only" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Back to domains" })).toBeDisabled();
    release();
    await screen.findByText(/Done:/);
  });

  it("skips DNS import when unticked", async () => {
    const { f } = cloudflare();
    const { user } = setup();
    await user.type(screen.getByLabelText("Domains, one per line"), "one.com");
    await user.click(screen.getByRole("checkbox", { name: /Import existing DNS records/ }));
    await user.click(screen.getByRole("button", { name: "Add 1 domain to Main" }));
    await screen.findByText(/Done:/);
    expect(f.mock.calls.some(([p]) => String(p).includes("dns_scan"))).toBe(false);
  });

  it("asks which account when the token sees several, and uses it", async () => {
    const { f } = cloudflare();
    const { user } = setup({ accounts: [A1, A2] });
    await user.selectOptions(screen.getByRole("combobox", { name: "Cloudflare account" }), A2.id);
    await user.type(screen.getByLabelText("Domains, one per line"), "one.com");
    await user.click(screen.getByRole("checkbox", { name: /Import existing DNS records/ }));
    await user.click(screen.getByRole("button", { name: "Add 1 domain to Client" }));
    await screen.findByText(/Done:/);
    expect(JSON.parse(String(f.mock.calls[0]![1]?.body))).toEqual({ account: A2.id, name: "one.com" });
  });

  it("copies just the nameservers, with visible confirmation", async () => {
    cloudflare();
    const { user } = setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await user.type(screen.getByLabelText("Domains, one per line"), "one.com");
    await user.click(screen.getByRole("checkbox", { name: /Import existing DNS records/ }));
    await user.click(screen.getByRole("button", { name: "Add 1 domain to Main" }));
    await screen.findByText(/Done:/);
    await user.click(screen.getByRole("button", { name: "Copy nameservers only" }));
    expect(writeText).toHaveBeenCalledWith("one.com\tkim.ns.cloudflare.com\trita.ns.cloudflare.com");
    expect(screen.getByRole("status", { name: "Action result" })).toHaveTextContent(/Copied/);
  });

  it("goes back to the domain list", async () => {
    cloudflare();
    const { user, onClose } = setup();
    await user.click(screen.getByRole("button", { name: "Back to domains" }));
    expect(onClose).toHaveBeenCalled();
  });
});
