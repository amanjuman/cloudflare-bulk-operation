import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DomainsTab } from "./DomainsTab";

const A1 = { id: "0123456789abcdef0123456789abcdef", name: "Main", type: "standard" };
const creds = { kind: "token" as const, token: "tok" };
const z = (name: string, status: string, ns: string[]) => ({
  id: name, name, status, plan: { name: "Free" }, name_servers: ns, account: A1, created_on: "2026-01-02T00:00:00Z",
});
const ZONES = [
  z("bravo.net", "pending", ["kim.ns", "rita.ns"]),
  z("alpha.com", "active", ["kim.ns", "rita.ns"]),
  z("charlie.org", "moved", ["uma.ns", "zed.ns"]),
];

function stub(zones = ZONES) {
  const f = vi.fn(async () =>
    Response.json({ success: true, errors: [], messages: [], result: zones, result_info: { page: 1, per_page: 50, count: zones.length, total_count: zones.length } }),
  );
  vi.stubGlobal("fetch", f);
  return f;
}
const names = () => screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[1]!.textContent);

afterEach(() => vi.unstubAllGlobals());

describe("DomainsTab", () => {
  it("lists every domain sorted by name with status, nameservers and account", async () => {
    stub();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    expect(await screen.findByText("alpha.com")).toBeInTheDocument();
    expect(names()).toEqual(["alpha.com", "bravo.net", "charlie.org"]);
    const row = screen.getByText("bravo.net").closest("tr")!;
    expect(within(row).getByText("pending")).toBeInTheDocument();
    expect(within(row).getByText("kim.ns")).toBeInTheDocument();
    expect(within(row).getByText("Main")).toBeInTheDocument();
    expect(screen.getByText(/3 domains · 1 active · 1 pending · 1 other/)).toBeInTheDocument();
  });

  it("searches, filters by status, and says how many are shown", async () => {
    stub();
    const user = userEvent.setup();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.type(screen.getByPlaceholderText("Search domains"), "uma");
    expect(names()).toEqual(["charlie.org"]);
    expect(screen.getByText(/Showing 1 of 3/)).toBeInTheDocument();
    await user.clear(screen.getByPlaceholderText("Search domains"));
    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "pending");
    expect(names()).toEqual(["bravo.net"]);
  });

  it("sorts by a column when its header is clicked, and reverses on a second click", async () => {
    stub();
    const user = userEvent.setup();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("button", { name: /Status/ }));
    expect(names()).toEqual(["alpha.com", "charlie.org", "bravo.net"]);
    await user.click(screen.getByRole("button", { name: /Status/ }));
    expect(names()).toEqual(["bravo.net", "charlie.org", "alpha.com"]);
  });

  it("copies nameservers of the selected domains, or of all shown when none are selected", async () => {
    stub();
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("button", { name: "Copy nameservers" }));
    expect(writeText).toHaveBeenLastCalledWith("alpha.com\tkim.ns\trita.ns\nbravo.net\tkim.ns\trita.ns\ncharlie.org\tuma.ns\tzed.ns");
    await user.click(screen.getByRole("checkbox", { name: "Select bravo.net" }));
    expect(screen.getByText(/1 selected/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Copy nameservers|Copied/ }));
    expect(writeText).toHaveBeenLastCalledWith("bravo.net\tkim.ns\trita.ns");
  });

  it("confirms on the button and under the toolbar right after copying", async () => {
    stub();
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("button", { name: "Copy nameservers" }));
    expect(await screen.findByRole("button", { name: "✓ Copied" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Action result" })).toHaveTextContent("Copied nameservers for 3 domains.");
  });

  it("confirms the CSV download the same way", async () => {
    stub();
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(click).toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "✓ Downloaded" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Action result" })).toHaveTextContent("Downloaded a CSV of 3 domains.");
  });

  it("puts the button label back after a moment", async () => {
    stub();
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("button", { name: "Copy nameservers" }));
    await screen.findByRole("button", { name: "✓ Copied" });
    expect(await screen.findByRole("button", { name: "Copy nameservers" }, { timeout: 4000 })).toBeInTheDocument();
  }, 8000);

  it("selects exactly the shown rows with the header checkbox", async () => {
    stub();
    const user = userEvent.setup();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.type(screen.getByPlaceholderText("Search domains"), "kim");
    await user.click(screen.getByRole("checkbox", { name: "Select all shown" }));
    expect(screen.getByText(/2 selected/)).toBeInTheDocument();
  });

  it("opens Add domains, and reloads the list on the way back", async () => {
    const f = stub();
    const user = userEvent.setup();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("button", { name: "Add domains" }));
    expect(screen.getByLabelText("Domains, one per line")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Domains, one per line"), "alpha.com");
    expect(screen.getByText("Already in Cloudflare; skipped.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to domains" }));
    await screen.findByText("alpha.com");
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("offers Remove selected only when something is selected, and opens the confirmation", async () => {
    stub();
    const user = userEvent.setup();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    expect(screen.queryByRole("button", { name: /Remove selected/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Select bravo.net" }));
    await user.click(screen.getByRole("button", { name: "Remove selected (1)" }));
    expect(screen.getByLabelText("Type 1 to confirm")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove 1 domain" })).toBeDisabled();
  });

  it("pauses selected domains after a confirmation, with progress", async () => {
    const f = stub();
    const user = userEvent.setup();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("checkbox", { name: "Select alpha.com" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "With selected" }), "pause");
    expect(screen.getByText("alpha.com")).toBeInTheDocument();
    const before = f.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Confirm: Pause Cloudflare (1)" }));
    expect(await screen.findByText(/Finished: 1 of 1/)).toBeInTheDocument();
    const [path, init] = f.mock.calls[before]! as unknown as [string, RequestInit];
    expect(path).toBe("/api/zones/alpha.com");
    expect(JSON.parse(String(init.body))).toEqual({ paused: true });
  });

  it("changes the SSL/TLS mode of selected domains after a confirmation", async () => {
    const f = stub();
    const user = userEvent.setup();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("checkbox", { name: "Select alpha.com" }));
    await user.click(screen.getByRole("checkbox", { name: "Select bravo.net" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "With selected" }), "ssl:full");
    const before = f.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Confirm: SSL/TLS mode: Full (2)" }));
    expect(await screen.findByText(/Finished: 2 of 2/)).toBeInTheDocument();
    const sentCalls = (f.mock.calls.slice(before) as unknown as [string, RequestInit][]).map(([p, i]) => `${i.method} ${p} ${String(i.body)}`);
    expect(sentCalls.sort()).toEqual(['PATCH /api/zones/alpha.com/settings/ssl {"value":"full"}', 'PATCH /api/zones/bravo.net/settings/ssl {"value":"full"}']);
  });

  it("offers every SSL/TLS change in the bulk menu", async () => {
    stub();
    const user = userEvent.setup();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("checkbox", { name: "Select alpha.com" }));
    const labels = within(screen.getByRole("combobox", { name: "With selected" })).getAllByRole("option").map((o) => o.textContent);
    for (const l of ["SSL/TLS mode: Off", "SSL/TLS mode: Flexible", "SSL/TLS mode: Full", "SSL/TLS mode: Full (strict)", "Always Use HTTPS: on", "Always Use HTTPS: off",
      "Automatic HTTPS Rewrites: on", "Minimum TLS: 1.2", "Minimum TLS: 1.3"]) expect(labels).toContain(l);
  });

  it("shows each domain's current SSL/TLS settings on request", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const p = String(input);
      const ok = (result: unknown) => Response.json({ success: true, errors: [], messages: [], result, result_info: { page: 1, per_page: 50, count: 3, total_count: 3 } });
      if (p.endsWith("/settings/ssl")) return ok({ id: "ssl", value: p.includes("alpha") ? "flexible" : "strict" });
      if (p.endsWith("/settings/always_use_https")) return ok({ id: "always_use_https", value: "on" });
      if (p.endsWith("/settings/min_tls_version")) return ok({ id: "min_tls_version", value: "1.2" });
      return ok(ZONES);
    }));
    const user = userEvent.setup();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("button", { name: "Show SSL settings" }));
    const row = (await screen.findByText("Flexible")).closest("tr")!;
    expect(within(row).getByText("alpha.com")).toBeInTheDocument();
    expect(within(row).getByText("1.2")).toBeInTheDocument();
    expect(within(screen.getByText("bravo.net").closest("tr")!).getByText("Full (strict)")).toBeInTheDocument();
  });

  it("reloads on Refresh", async () => {
    const f = stub();
    const user = userEvent.setup();
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    await screen.findByText("alpha.com");
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText("alpha.com");
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("shows Cloudflare's error when loading fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      Response.json({ success: false, errors: [{ code: 9109, message: "Unauthorized to access requested resource" }], messages: [], result: null }, { status: 403 }),
    ));
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    expect(await screen.findByText(/Unauthorized to access requested resource/)).toBeInTheDocument();
  });

  it("says so when there are no domains", async () => {
    stub([]);
    render(<DomainsTab accounts={[A1]} credentials={creds} />);
    expect(await screen.findByText(/No domains in/)).toBeInTheDocument();
  });
});
