import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SslTab } from "./SslTab";

const A1 = { id: "0123456789abcdef0123456789abcdef", name: "Main", type: "standard" };
const creds = { kind: "token" as const, token: "tok" };
const z = (name: string) => ({ id: name, name, status: "active", plan: { name: "Free" }, name_servers: [], account: A1, created_on: "2026-01-02T00:00:00Z" });
const ZONES = [z("alpha.com"), z("bravo.net")];
const ok = (result: unknown) => Response.json({ success: true, errors: [], messages: [], result, result_info: { page: 1, per_page: 50, count: 2, total_count: 2 } });

function cloudflare() {
  const writes: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = String(input);
    if ((init?.method ?? "GET") !== "GET") {
      writes.push(`${init!.method} ${p} ${String(init!.body)}`);
      return ok({});
    }
    if (p.endsWith("/settings/ssl")) return ok({ value: p.includes("alpha") ? "flexible" : "strict" });
    if (p.endsWith("/settings/always_use_https")) return ok({ value: "off" });
    if (p.endsWith("/settings/automatic_https_rewrites")) return ok({ value: "on" });
    if (p.endsWith("/settings/min_tls_version")) return ok({ value: "1.0" });
    return ok(ZONES);
  }));
  return writes;
}

afterEach(() => vi.unstubAllGlobals());

describe("SslTab", () => {
  it("shows every domain's current SSL/TLS settings without being asked", async () => {
    cloudflare();
    render(<SslTab accounts={[A1]} credentials={creds} />);
    expect(screen.getByRole("heading", { name: "SSL/TLS" })).toBeInTheDocument();
    const row = (await screen.findByRole("cell", { name: "Flexible" })).closest("tr")!;
    expect(within(row).getByText("alpha.com")).toBeInTheDocument();
    expect(within(row).getByText("1.0")).toBeInTheDocument();
    expect(within(screen.getByRole("cell", { name: "bravo.net" }).closest("tr")!).getByRole("cell", { name: "Full (strict)" })).toBeInTheDocument();
  });

  it("previews only the real changes for the selected domains, then applies them", async () => {
    const writes = cloudflare();
    const user = userEvent.setup();
    render(<SslTab accounts={[A1]} credentials={creds} />);
    await screen.findByRole("cell", { name: "Flexible" });
    expect(screen.getByRole("button", { name: /Preview changes/ })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Select all shown" }));
    await user.selectOptions(screen.getByLabelText("SSL/TLS encryption mode"), "strict");
    await user.selectOptions(screen.getByLabelText("Always Use HTTPS"), "on");
    await user.click(screen.getByRole("button", { name: "Preview changes for 2 domains" }));
    const preview = screen.getByRole("table", { name: "SSL/TLS changes" });
    expect(within(preview).getAllByRole("row")).toHaveLength(4); // header + 3 changes
    expect(within(preview).getByText("Flexible → Full (strict)")).toBeInTheDocument();
    expect(screen.getByText(/1 already set/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply 3 changes" }));
    expect(await screen.findByText(/Finished: 3 of 3/)).toBeInTheDocument();
    expect(writes.sort()).toEqual([
      'PATCH /api/zones/alpha.com/settings/always_use_https {"value":"on"}',
      'PATCH /api/zones/alpha.com/settings/ssl {"value":"strict"}',
      'PATCH /api/zones/bravo.net/settings/always_use_https {"value":"on"}',
    ]);
  });
});
