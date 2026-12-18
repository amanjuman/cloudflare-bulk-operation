import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RedirectsTab } from "./RedirectsTab";

const A1 = { id: "0123456789abcdef0123456789abcdef", name: "Main", type: "standard" };
const creds = { kind: "token" as const, token: "tok" };
const Z1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const Z2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const RS = "11111111111111111111111111111111";
const zone = (id: string, name: string) => ({ id, name, status: "active", plan: { name: "Free" }, name_servers: [], account: A1, created_on: "" });
const ok = (result: unknown, n?: number) => Response.json({ success: true, errors: [], messages: [], result, result_info: n === undefined ? undefined : { page: 1, per_page: 100, count: n, total_count: n } });
const notFound = () => Response.json({ success: false, errors: [{ code: 10003, message: "not found" }], messages: [], result: null }, { status: 404 });
const EXISTING = {
  id: "r1", expression: '(http.host eq "b.net" or http.host eq "www.b.net")', description: "cfbm: whole domain b.net", enabled: true, action: "redirect",
  action_parameters: { from_value: { status_code: 302, target_url: { value: "https://old.example" } } },
};

function cloudflare() {
  const writes: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path.startsWith("/api/zones?")) return ok([zone(Z1, "a.com"), zone(Z2, "b.net")], 2);
    if (method === "GET" && path.endsWith(`${Z1}/redirects`)) return notFound();
    if (method === "GET" && path.endsWith(`${Z2}/redirects`)) return ok({ id: RS, rules: [EXISTING] });
    if (method === "GET" && path.includes(`${Z1}/dns_records`)) return ok([{ id: "d1", type: "A", name: "a.com", content: "192.0.2.9", ttl: 1, proxied: false, proxiable: true }], 1);
    if (method === "GET" && path.includes(`${Z2}/dns_records`)) return ok([
      { id: "d2", type: "A", name: "b.net", content: "192.0.2.9", ttl: 1, proxied: true, proxiable: true },
      { id: "d3", type: "CNAME", name: "www.b.net", content: "b.net", ttl: 1, proxied: true, proxiable: true },
    ], 2);
    writes.push(`${method} ${path} ${init?.body ?? ""}`.trim());
    return ok({ id: "new" });
  }));
  return writes;
}

async function pickBoth() {
  const user = userEvent.setup();
  render(<RedirectsTab accounts={[A1]} credentials={creds} />);
  await screen.findByText("a.com");
  await user.click(screen.getAllByRole("checkbox", { name: "Select all shown" })[0]!);
  return user;
}

afterEach(() => vi.unstubAllGlobals());

describe("RedirectsTab", () => {
  it("previews a whole-domain redirect: creates the ruleset where none exists, replaces the same-source rule, adds DNS placeholders, warns about unproxied records, then applies", async () => {
    const writes = cloudflare();
    const user = await pickBoth();
    await user.type(screen.getByLabelText(/Target URL/), "https://new.example");
    await user.click(screen.getByRole("button", { name: "Preview for 2 domains" }));
    const preview = await screen.findByRole("table", { name: "Redirect preview" });
    expect(writes).toEqual([]);
    expect(within(preview).getByText("A www.a.com 192.0.2.1 (proxied)")).toBeInTheDocument();
    expect(within(preview).getAllByText("Create rule")).toHaveLength(1);
    expect(within(preview).getAllByText("Replace rule")).toHaveLength(1);
    expect(screen.getByText(/a.com has a DNS record that is not proxied/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Apply 3 changes" }));
    expect(await screen.findByText(/Finished: 3 of 3 · 3 done · 0 failed/)).toBeInTheDocument();
    const rule = (d: string) => JSON.stringify({
      expression: `(http.host eq "${d}" or http.host eq "www.${d}")`, description: `cfbm: whole domain ${d}`, action: "redirect", enabled: true,
      action_parameters: { from_value: { status_code: 301, target_url: { expression: 'concat("https://new.example", http.request.uri.path)' }, preserve_query_string: true } },
    });
    expect(writes).toEqual([
      `POST /api/zones/${Z1}/dns_records {"type":"A","content":"192.0.2.1","ttl":1,"proxied":true,"name":"www.a.com"}`,
      `POST /api/zones/${Z1}/redirects/init ${rule("a.com")}`,
      `PATCH /api/zones/${Z2}/redirects/${RS}/rules/r1 ${rule("b.net")}`,
    ]);
  });

  it("skips domains that already have the same redirect when asked", async () => {
    cloudflare();
    const user = await pickBoth();
    await user.type(screen.getByLabelText(/Target URL/), "https://new.example");
    await user.selectOptions(screen.getByLabelText("Existing redirect"), "skip");
    await user.click(screen.getByRole("button", { name: "Preview for 2 domains" }));
    const preview = await screen.findByRole("table", { name: "Redirect preview" });
    expect(within(preview).getByText("a redirect for the same source already exists")).toBeInTheDocument();
  });

  it("builds a custom redirect from conditions", async () => {
    const writes = cloudflare();
    const user = await pickBoth();
    await user.click(screen.getByRole("radio", { name: "Custom" }));
    await user.click(screen.getByRole("button", { name: "+ Condition" }));
    await user.type(screen.getByLabelText("Value 2"), "/blog");
    await user.selectOptions(screen.getByLabelText("Operator 2"), "starts");
    await user.type(screen.getByLabelText(/Target URL/), "https://@/news");
    await user.click(screen.getByLabelText(/Create placeholder/));
    await user.click(screen.getByRole("button", { name: "Preview for 2 domains" }));
    await screen.findByRole("table", { name: "Redirect preview" });
    await user.click(screen.getByRole("button", { name: "Apply 2 changes" }));
    await screen.findByText(/Finished: 2 of 2/);
    expect(writes[0]).toContain('"expression":"(http.host eq \\"a.com\\" and starts_with(http.request.uri.path, \\"/blog\\"))"');
    expect(writes[0]).toContain('"target_url":{"value":"https://a.com/news"}');
    expect(writes[1]).toMatch(new RegExp(`^POST /api/zones/${Z2}/redirects/${RS}/rules `));
  });

  it("lists existing redirects, deletes selected ones after a preview, and copies one to other domains", async () => {
    const writes = cloudflare();
    const user = await pickBoth();
    await user.click(screen.getByRole("button", { name: "Load redirects (2)" }));
    const row = await screen.findByRole("checkbox", { name: /Select b.net \(http.host eq "b.net"/ });
    expect(screen.getByText("https://old.example")).toBeInTheDocument();
    await user.click(row);

    await user.click(screen.getByRole("button", { name: "Copy to other domains" }));
    const preview = await screen.findByRole("table", { name: "Redirect preview" });
    expect(within(preview).getByText(/http.host eq "a.com" or http.host eq "www.a.com"\) → https:\/\/old.example \(302\)/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));

    await user.click(screen.getByRole("button", { name: "Delete selected (1)" }));
    expect(writes).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Apply 1 changes" }));
    await screen.findByText(/Finished: 1 of 1/);
    expect(writes).toEqual([`DELETE /api/zones/${Z2}/redirects/${RS}/rules/r1`]);
  });
});
