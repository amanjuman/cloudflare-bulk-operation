import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DmarcManagement } from "./DmarcManagement";

const creds = { kind: "token" as const, token: "tok" };
const Z1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const Z2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const Z3 = "cccccccccccccccccccccccccccccccc";
const ZONES = [{ id: Z1, name: "a.com" }, { id: Z2, name: "b.net" }];
const ok = (result: unknown) => Response.json({ success: true, errors: [], messages: [], result });

function cloudflare() {
  const writes: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = String(input);
    if ((init?.method ?? "GET") !== "GET") {
      writes.push(`${init!.method} ${p} ${String(init!.body)}`);
      return ok({ enabled: true });
    }
    if (p.includes(Z3)) return ok({ enabled: false, status: "missing-dmarc-report" });
    return p.includes(Z1) ? ok({ enabled: true, rua_prefix: "x" }) : ok({ enabled: false, status: "missing-dmarc-rua" });
  }));
  return writes;
}

afterEach(() => vi.unstubAllGlobals());

describe("DmarcManagement", () => {
  it("shows whether Cloudflare DMARC Management is on for each domain", async () => {
    cloudflare();
    render(<DmarcManagement zones={ZONES} credentials={creds} onChanged={() => {}} />);
    const section = screen.getByRole("region", { name: "Cloudflare DMARC Management" });
    const a = (await within(section).findByRole("cell", { name: "a.com" })).closest("tr")!;
    expect(within(a).getByText("On")).toBeInTheDocument();
    const b = within(section).getByRole("cell", { name: "b.net" }).closest("tr")!;
    expect(within(b).getByText("Off")).toBeInTheDocument();
    expect(within(b).getByText(/does not send reports to Cloudflare/)).toBeInTheDocument();
  });

  it("turns it on for the domains that are off, after a confirmation", async () => {
    const writes = cloudflare();
    const onChanged = vi.fn();
    const user = userEvent.setup();
    render(<DmarcManagement zones={ZONES} credentials={creds} onChanged={onChanged} />);
    await user.click(await screen.findByRole("button", { name: "Turn on for 1 domain" }));
    expect(screen.getByText("b.net", { selector: ".m" })).toBeInTheDocument();
    expect(writes).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Confirm: turn on for 1 domain" }));
    expect(await screen.findByText(/Finished: 1 of 1/)).toBeInTheDocument();
    expect(writes).toEqual([`PATCH /api/zones/${Z2}/dmarc_management {"enabled":true}`]);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(onChanged).toHaveBeenCalled();
  });

  it("filters to the domains where it is off and turns it on for only the ticked ones", async () => {
    const writes = cloudflare();
    const user = userEvent.setup();
    render(<DmarcManagement zones={[...ZONES, { id: Z3, name: "c.org" }]} credentials={creds} onChanged={() => {}} />);
    const section = screen.getByRole("region", { name: "Cloudflare DMARC Management" });
    await within(section).findByRole("cell", { name: "c.org" });
    await user.selectOptions(within(section).getByLabelText("Show"), "Off (2)");
    expect(within(section).queryByRole("cell", { name: "a.com" })).not.toBeInTheDocument();
    expect(within(section).getByRole("cell", { name: "b.net" })).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Turn on for 2 domains" })).toBeInTheDocument();
    await user.click(within(section).getByRole("checkbox", { name: "Select c.org" }));
    await user.click(within(section).getByRole("button", { name: "Turn on for 1 domain" }));
    await user.click(screen.getByRole("button", { name: "Confirm: turn on for 1 domain" }));
    expect(await screen.findByText(/Finished: 1 of 1/)).toBeInTheDocument();
    expect(writes).toEqual([`PATCH /api/zones/${Z3}/dmarc_management {"enabled":true}`]);
  });
});
