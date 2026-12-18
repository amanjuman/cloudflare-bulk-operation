import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RemoveDomains } from "./RemoveDomains";
import type { Domain } from "../lib/domains";

const creds = { kind: "token" as const, token: "tok" };
const d = (name: string, id: string): Domain => ({
  id, name, status: "active", plan: "Free", ns1: "", ns2: "", nameservers: [], accountId: "a", account: "Main", added: "", paused: false, devMode: "off", modified: "",
});
const DOMAINS = [d("one.com", "z1"), d("two.com", "z2")];

function stub(failFor = "") {
  const f = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
    String(input).endsWith(failFor) && failFor
      ? Response.json({ success: false, errors: [{ code: 1001, message: "Zone is locked" }], messages: [], result: null }, { status: 400 })
      : Response.json({ success: true, errors: [], messages: [], result: { id: "x" } }),
  );
  vi.stubGlobal("fetch", f);
  return f;
}
const setup = () => {
  const onClose = vi.fn();
  render(<RemoveDomains domains={DOMAINS} credentials={creds} onClose={onClose} />);
  return { user: userEvent.setup(), onClose };
};

afterEach(() => vi.unstubAllGlobals());

describe("RemoveDomains", () => {
  it("lists what will be removed and needs the count typed before anything is sent", async () => {
    const f = stub();
    const { user } = setup();
    expect(screen.getByText("one.com")).toBeInTheDocument();
    expect(screen.getByText("two.com")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Remove 2 domains" });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText(/Type 2 to confirm/), "3");
    expect(button).toBeDisabled();
    await user.clear(screen.getByLabelText(/Type 2 to confirm/));
    await user.type(screen.getByLabelText(/Type 2 to confirm/), "2");
    expect(button).toBeEnabled();
    expect(f).not.toHaveBeenCalled();
  });

  it("removes each domain and reports the result per row", async () => {
    const f = stub("/z2");
    const { user } = setup();
    await user.type(screen.getByLabelText(/Type 2 to confirm/), "2");
    await user.click(screen.getByRole("button", { name: "Remove 2 domains" }));
    expect(await screen.findByText(/Done: 1 removed · 1 failed/)).toBeInTheDocument();
    expect(f.mock.calls.map(([p, i]) => `${i?.method} ${String(p)}`)).toEqual(["DELETE /api/zones/z1", "DELETE /api/zones/z2"]);
    const row = (n: string) => screen.getByRole("cell", { name: n }).closest("tr")!;
    expect(within(row("one.com")).getByText("removed")).toBeInTheDocument();
    expect(within(row("two.com")).getByText("Zone is locked")).toBeInTheDocument();
  });

  it("cancels without sending anything", async () => {
    const f = stub();
    const { user, onClose } = setup();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(f).not.toHaveBeenCalled();
  });
});
