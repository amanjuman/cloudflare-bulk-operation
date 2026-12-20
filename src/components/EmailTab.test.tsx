import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmailTab } from "./EmailTab";

const A1 = { id: "0123456789abcdef0123456789abcdef", name: "Main", type: "standard" };
const creds = { kind: "token" as const, token: "tok" };
const ZA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ZB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const ZC = "cccccccccccccccccccccccccccccccc";
const SUB = "3f1c2a90-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
const zone = (id: string, name: string) => ({ id, name, status: "active", plan: { name: "Free" }, name_servers: [], account: A1, created_on: "" });
const ok = (result: unknown, n?: number) => Response.json({ success: true, errors: [], messages: [], result, result_info: n === undefined ? undefined : { page: 1, per_page: 50, count: n, total_count: n } });

function cloudflare() {
  const writes: string[] = [];
  const previews: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path.startsWith("/api/zones?")) return ok([zone(ZA, "a.com"), zone(ZB, "b.net"), zone(ZC, "c.org")], 3);
    if (method === "GET" && path.endsWith("/email_sending")) return ok(path.includes(ZB) ? [{ id: SUB, name: "b.net", enabled: true }] : []);
    if (method === "GET" && path.endsWith("/dns_status")) return ok({ status: path.includes(ZB) ? "ready" : "unconfigured", errors: path.includes(ZB) ? [] : [{ code: "mx.missing" }], records: [] });
    if (path.endsWith("/email_sending/preview")) {
      previews.push(body.name);
      return ok(path.includes(ZC)
        ? { errors: [{ code: "mx.foreign" }], records: [] }
        : { errors: [], records: [{ type: "MX", name: `cf-bounce.${body.name}`, content: "route1.mx.cloudflare.net", priority: 10 }] });
    }
    writes.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
    if (method === "POST" && path.endsWith("/email_sending")) return ok({ id: SUB, name: body.name, enabled: true });
    if (method === "POST" && path.endsWith("/dns")) return ok({ status: "ready", errors: [], records: [] });
    return ok(null);
  }));
  return { writes, previews };
}
afterEach(() => vi.unstubAllGlobals());

async function open() {
  const user = userEvent.setup();
  render(<EmailTab accounts={[A1]} credentials={creds} />);
  await screen.findByRole("cell", { name: "Ready" });
  return user;
}
const pick = async (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(screen.getByRole("checkbox", { name: new RegExp(`^Select ${name.replace(".", "\\.")}`) }));

describe("EmailTab", () => {
  it("shows which domains are onboarded and their DNS status", async () => {
    cloudflare();
    await open();
    const row = (name: string) => screen.getByRole("checkbox", { name: `Select ${name}` }).closest("tr")!;
    expect(within(row("b.net")).getByRole("cell", { name: "On" })).toBeInTheDocument();
    expect(within(row("a.com")).getByRole("cell", { name: "Off" })).toBeInTheDocument();
  });

  it("previews onboarding without changing anything, skips domains that need manual cleanup, then onboards the rest", async () => {
    const { writes, previews } = cloudflare();
    const user = await open();
    await pick(user, "a.com");
    await pick(user, "c.org");
    await user.click(screen.getByRole("button", { name: "Preview onboarding for 2 domains" }));
    const table = await screen.findByRole("table", { name: "Onboarding preview" });
    expect(previews).toEqual(["a.com", "c.org"]);
    expect(within(table).getByText(/MX cf-bounce\.a\.com/)).toBeInTheDocument();
    expect(within(table).getByText(/another mail provider/)).toBeInTheDocument();
    expect(within(table).getByText("Skipped: fix this first")).toBeInTheDocument();
    expect(writes).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Onboard 1 domain" }));
    expect(await screen.findByText(/Finished: 1 of 1/)).toBeInTheDocument();
    expect(writes).toEqual([
      `POST /api/zones/${ZA}/email_sending {"name":"a.com"}`,
      `POST /api/zones/${ZA}/email_sending/${SUB}/dns`,
    ]);
  });

  it("skips domains that are already on in the preview, without asking Cloudflare", async () => {
    const { previews } = cloudflare();
    const user = await open();
    await pick(user, "b.net");
    await user.click(screen.getByRole("button", { name: "Preview onboarding for 1 domain" }));
    const table = await screen.findByRole("table", { name: "Onboarding preview" });
    expect(within(table).getByText("Already on: skipped")).toBeInTheDocument();
    expect(previews).toEqual([]);
    expect(screen.getByRole("button", { name: "Onboard 0 domains" })).toBeDisabled();
  });

  it("can send from a subdomain of each domain instead", async () => {
    const { previews } = cloudflare();
    const user = await open();
    await pick(user, "a.com");
    await user.selectOptions(screen.getByLabelText("Send from"), "sub");
    await user.type(screen.getByLabelText("Subdomain"), "mail");
    await user.click(screen.getByRole("button", { name: "Preview onboarding for 1 domain" }));
    await screen.findByRole("table", { name: "Onboarding preview" });
    expect(previews).toEqual(["mail.a.com"]);
  });

  it("turns sending off only after a confirmation", async () => {
    const { writes } = cloudflare();
    const user = await open();
    await pick(user, "b.net");
    await user.click(screen.getByRole("button", { name: "Turn off for 1 domain" }));
    expect(screen.getByText(/removes Cloudflare's sending DNS records/)).toBeInTheDocument();
    expect(screen.getByText(/mail sent from them through Cloudflare stops/)).toBeInTheDocument();
    expect(writes).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Turn off sending for 1 domain" }));
    expect(await screen.findByText(/Finished: 1 of 1/)).toBeInTheDocument();
    expect(writes).toEqual([`DELETE /api/zones/${ZB}/email_sending/${SUB}`]);
  });
});
