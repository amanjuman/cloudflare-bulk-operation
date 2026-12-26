import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { clearActivity } from "./lib/activity";
import { resetUsage } from "./lib/usage";
import { ACCOUNT_TOKEN_TEMPLATE_URL, USER_TOKEN_TEMPLATE_URL } from "./permissions";

const KEY = "cfbm.credentials";
const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const accounts = (list: { id: string; name: string }[]) =>
  jsonRes({
    success: true,
    errors: [],
    messages: [],
    result: list.map((a) => ({ ...a, type: "standard" })),
    result_info: { page: 1, per_page: 50, count: list.length, total_count: list.length },
  });

function stubFetch(impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}

const ZONE = "fedcba9876543210fedcba9876543210";
const denied = () =>
  jsonRes({ success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null }, 403);
const okRes = (result: unknown) => jsonRes({ success: true, errors: [], messages: [], result });

/** Accounts for /api/accounts, one domain for /api/zones, and each read-only check passing unless listed in `deny`. */
function cloudflare(list: { id: string; name: string }[], deny: string[] = [], accountTokenFor?: string) {
  return stubFetch(async (input) => {
    const path = String(input);
    if (path === "/api/token/verify") return accountTokenFor ? denied() : okRes({ status: "active" });
    if (path.endsWith("/token/verify")) return path.includes(accountTokenFor ?? "-") ? okRes({ status: "active" }) : denied();
    if (path.startsWith("/api/accounts")) return accounts(list);
    if (path.startsWith("/api/zones?")) return okRes([{ id: ZONE, name: "example.com" }]);
    if (deny.some((d) => path.includes(d))) return denied();
    return okRes([]);
  });
}

async function connectWithToken(token = "tok", remember = false) {
  const user = userEvent.setup();
  render(<App />);
  await user.type(await screen.findByLabelText("Cloudflare API token"), token);
  if (remember) await user.click(screen.getByRole("checkbox", { name: "Remember on this device" }));
  await user.click(screen.getByRole("button", { name: "Connect" }));
  return user;
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  clearActivity();
  resetUsage();
});
afterEach(() => vi.unstubAllGlobals());

describe("App", () => {
  it("checks the token's permissions after connecting, then continues to the app", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    const user = await connectWithToken();
    expect(await screen.findByRole("heading", { name: "Token permissions" })).toBeInTheDocument();
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getAllByRole("cell")[0]!.textContent)).toEqual([
      "Account Settings: Read",
      "Zone: Edit",
      "DNS: Edit",
      "Single Redirect: Edit",
      "Zone Settings: Edit",
      "Email Sending: Edit",
    ]);
    for (const r of rows) expect(within(r).getByText("Found")).toBeInTheDocument();
    expect(screen.getByText(/nothing was changed/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("tab", { name: "Domains" })).toBeInTheDocument();
  });

  it("lists missing permissions with a link to fix them, and can check again", async () => {
    const f = cloudflare([{ id: "a1", name: "Main" }], ["/dns_records", "/redirects"]);
    const user = await connectWithToken();
    expect(await screen.findByText(/missing permissions this app needs/i)).toBeInTheDocument();
    const row = (name: string) => screen.getByRole("cell", { name }).closest("tr")!;
    expect(within(row("DNS: Edit")).getByText("Missing")).toBeInTheDocument();
    expect(within(row("Single Redirect: Edit")).getByText("Missing")).toBeInTheDocument();
    expect(within(row("Zone Settings: Edit")).getByText("Found")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /edit the token on cloudflare/i })).toHaveAttribute(
      "href",
      "https://dash.cloudflare.com/profile/api-tokens",
    );
    expect(screen.queryByRole("tab", { name: "Domains" })).not.toBeInTheDocument();

    const before = f.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(f.mock.calls.length).toBe(before + 5));
    await user.click(await screen.findByRole("button", { name: "Continue anyway" }));
    expect(await screen.findByRole("tab", { name: "Domains" })).toBeInTheDocument();
  });

  it("says it is a user token and links to the profile token page", async () => {
    cloudflare([{ id: "a1", name: "Main" }], ["/settings/ssl"]);
    await connectWithToken();
    expect(await screen.findByText(/User API token/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /edit the token on cloudflare/i })).toHaveAttribute(
      "href",
      "https://dash.cloudflare.com/profile/api-tokens",
    );
  });

  it("says it is an account token and links to that account's token page", async () => {
    const id = "0123456789abcdef0123456789abcdef";
    cloudflare([{ id, name: "Main" }], ["/settings/ssl"], id);
    await connectWithToken();
    expect(await screen.findByText(/Account API token/)).toBeInTheDocument();
    expect(screen.getByText(/only works for Main/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /edit the token on cloudflare/i })).toHaveAttribute(
      "href",
      `https://dash.cloudflare.com/${id}/api-tokens`,
    );
  });

  it("offers ready-made user and account tokens on the connect page", async () => {
    render(<App />);
    expect(await screen.findByRole("link", { name: /create a user token/i })).toHaveAttribute("href", USER_TOKEN_TEMPLATE_URL);
    expect(screen.getByRole("link", { name: /create an account token/i })).toHaveAttribute("href", ACCOUNT_TOKEN_TEMPLATE_URL);
  });

  it("checks each account the token can see", async () => {
    cloudflare([{ id: "a1", name: "One" }, { id: "a2", name: "Two" }]);
    await connectWithToken();
    expect(await screen.findByRole("heading", { name: "One" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Two" })).toBeInTheDocument();
  });

  it("on reload, goes straight to the app when nothing is missing", async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "stored" }));
    cloudflare([{ id: "a1", name: "Main" }]);
    render(<App />);
    expect(await screen.findByRole("tab", { name: "Domains" })).toBeInTheDocument();
  });

  it("on reload after the check passed, reopens the app on the same tab without checking permissions again", async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "stored" }));
    sessionStorage.setItem("cfbm.permissionsOk", "1");
    window.location.hash = "#dns";
    const f = cloudflare([{ id: "a1", name: "Main" }], ["/settings/ssl"]);
    render(<App />);
    expect(await screen.findByRole("tab", { name: "DNS", selected: true })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Token permissions" })).not.toBeInTheDocument();
    expect(f.mock.calls.map(([u]) => String(u)).filter((u) => u.includes("/settings/ssl"))).toEqual([]);
    window.location.hash = "";
  });

  it("has its own menu entries for adding domains and copying DNS", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    sessionStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "tok" }));
    sessionStorage.setItem("cfbm.permissionsOk", "1");
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("tab", { name: "Add domains" }));
    expect(await screen.findByLabelText("Domains, one per line")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Back to domains" }));
    expect(await screen.findByRole("tab", { name: "Domains", selected: true })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Add domains" }));
    expect(await screen.findByLabelText("Domains, one per line")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Copy DNS" }));
    expect(await screen.findByRole("heading", { name: "Copy DNS to other domains" })).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "TXT & SPF check" }));
    expect(await screen.findByRole("heading", { name: "TXT & SPF check" })).toBeVisible();
  });

  it("keeps the open tab in the address so a reload returns to it", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    const user = await connectWithToken();
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    await user.click(await screen.findByRole("tab", { name: "Redirects" }));
    expect(window.location.hash).toBe("#redirects");
    expect(sessionStorage.getItem("cfbm.permissionsOk")).toBe("1");
    window.location.hash = "";
  });

  it("on reload, stops at the permission check when something is missing", async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "stored" }));
    cloudflare([{ id: "a1", name: "Main" }], ["/settings/ssl"]);
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Token permissions" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Domains" })).not.toBeInTheDocument();
  });

  it("connects with a token and shows the app shell", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    const user = await connectWithToken();
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await within(screen.getByRole("banner")).findByText("Main")).toBeInTheDocument();
    for (const tab of ["Domains", "DNS", "Redirects"]) expect(screen.getByRole("tab", { name: tab })).toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("remembers on this device when ticked", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    const user = await connectWithToken("tok", true);
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    await within(await screen.findByRole("banner")).findByText("Main");
    expect(localStorage.getItem(KEY)).not.toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("shows the account count when the token sees several accounts", async () => {
    cloudflare([{ id: "a1", name: "One" }, { id: "a2", name: "Two" }]);
    const user = await connectWithToken();
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByText("2 accounts")).toHaveAttribute("title", "One, Two");
  });

  it("shows Cloudflare's rejection and stores nothing", async () => {
    stubFetch(async () =>
      jsonRes({ success: false, errors: [{ code: 9109, message: "Invalid access token" }], messages: [], result: null }, 403),
    );
    await connectWithToken();
    expect(await screen.findByText("Cloudflare did not accept these credentials.")).toBeInTheDocument();
    expect(screen.getByText("Invalid access token")).toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("says the check could not run when Cloudflare is unreachable", async () => {
    stubFetch(async () =>
      jsonRes({ success: false, errors: [{ code: "upstream_unreachable", message: "Could not reach Cloudflare. Try again in a moment." }], messages: [], result: null }, 502),
    );
    await connectWithToken();
    expect(await screen.findByText("Could not check the credentials right now.")).toBeInTheDocument();
    expect(screen.getByText("Could not reach Cloudflare. Try again in a moment.")).toBeInTheDocument();
  });

  it("does not blame Cloudflare for this site's own refusals, and keeps saved credentials", async () => {
    localStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "saved" }));
    stubFetch(async () =>
      jsonRes({ success: false, errors: [{ code: "cross_site", message: "Cross-site requests are not allowed" }], messages: [], result: null }, 403),
    );
    render(<App />);
    expect(await screen.findByText("This site refused the request.")).toBeInTheDocument();
    expect(screen.getByText("Cross-site requests are not allowed")).toBeInTheDocument();
    expect(screen.queryByText("Cloudflare did not accept these credentials.")).not.toBeInTheDocument();
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it("explains an invisible character picked up when copying the token", async () => {
    stubFetch(async () => accounts([{ id: "a1", name: "Main" }]));
    await connectWithToken("abc\u200Bdef");
    expect(await screen.findByText("These credentials contain a character that cannot be sent.")).toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("explains a token that sees no accounts", async () => {
    stubFetch(async () => accounts([]));
    await connectWithToken();
    expect(
      await screen.findByText(
        'Connected, but these credentials cannot see any Cloudflare account. Give the token the "Account Settings: Read" permission.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect" })).toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("on reload after the chosen time is up, forgets the token and says to delete it on Cloudflare", async () => {
    const f = cloudflare([{ id: "a1", name: "Main" }]);
    sessionStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "tok" }));
    sessionStorage.setItem("cfbm.signOutAt", String(Date.now() - 1000));
    render(<App />);
    expect(await screen.findByText(/time limit you chose is up/)).toBeInTheDocument();
    expect(screen.getByText(/delete it on Cloudflare/)).toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it("signs out by itself when the time is up while working", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    sessionStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "tok" }));
    sessionStorage.setItem("cfbm.permissionsOk", "1");
    sessionStorage.setItem("cfbm.signOutAt", String(Date.now() + 1500));
    render(<App />);
    expect(await screen.findByText(/Signs out in less than a minute/)).toBeInTheDocument();
    expect(await screen.findByText(/time limit you chose is up/, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("uses the sign-out time picked on the connect page", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    const user = userEvent.setup();
    render(<App />);
    await user.type(await screen.findByLabelText("Cloudflare API token"), "tok");
    await user.selectOptions(screen.getByLabelText("Sign out after"), "1h");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/Signs out in (59|60) min/)).toBeInTheDocument();
  });

  it("saves a key under a company name; after disconnecting it connects again in one click, and can be forgotten", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    const user = userEvent.setup();
    render(<App />);
    await user.type(await screen.findByLabelText("Cloudflare API token"), "tok-acme");
    await user.click(screen.getByRole("checkbox", { name: "Save this key in this browser" }));
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
    await user.type(screen.getByLabelText("Company name"), "Acme");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await within(screen.getByRole("banner")).findByText("Acme")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    const saved = await screen.findByRole("region", { name: "Saved keys" });
    await user.click(within(saved).getByRole("button", { name: "Connect to Acme" }));
    expect(await screen.findByRole("tab", { name: "Domains" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await user.click(within(await screen.findByRole("region", { name: "Saved keys" })).getByRole("button", { name: "Forget Acme" }));
    expect(screen.queryByRole("region", { name: "Saved keys" })).not.toBeInTheDocument();
    expect(localStorage.getItem("cfbm.savedKeys")).toBeNull();
  });

  it("switches to another saved company from the side menu", async () => {
    const fetch = cloudflare([{ id: "a1", name: "Main" }]);
    localStorage.setItem("cfbm.savedKeys", JSON.stringify([{ tag: "Acme", credentials: { kind: "token", token: "tok-a" } }, { tag: "Beta", credentials: { kind: "token", token: "tok-b" } }]));
    const user = userEvent.setup();
    render(<App />);
    await user.click(within(await screen.findByRole("region", { name: "Saved keys" })).getByRole("button", { name: "Connect to Acme" }));
    const banner = await screen.findByRole("banner");
    await within(banner).findByText("Acme");
    fetch.mockClear();
    await user.selectOptions(within(banner).getByLabelText("Switch company"), "Beta");
    expect(await within(await screen.findByRole("banner")).findByText("Beta")).toBeInTheDocument();
    const auth = fetch.mock.calls.map(([, init]) => (init?.headers as Record<string, string>)?.Authorization);
    expect(auth).toContain("Bearer tok-b");
    expect(auth).not.toContain("Bearer tok-a");
    expect(sessionStorage.getItem(KEY)).toContain("tok-b");
  });

  it("disconnects and wipes stored credentials", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    const user = await connectWithToken("tok", true);
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    await user.click(await screen.findByRole("button", { name: "Disconnect" }));
    expect(await screen.findByRole("button", { name: "Connect" })).toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("lists calls in the Activity log, and Esc closes it", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    const user = await connectWithToken();
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    await screen.findByText("example.com");
    await user.click(await screen.findByRole("button", { name: "Activity log" }));
    const drawer = screen.getByRole("dialog", { name: "Activity log" });
    expect(within(drawer).getByText("/api/accounts?page=1")).toBeInTheDocument();
    expect(within(drawer).getByText(`/api/zones/${ZONE}/dns_records?page=1`)).toBeInTheDocument();
    expect(within(drawer).getAllByText("200")).toHaveLength(8);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Activity log" })).not.toBeInTheDocument();
  });

  it("shows the usage meter", async () => {
    cloudflare([{ id: "a1", name: "Main" }]);
    const user = await connectWithToken();
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByText("8 / 1,200")).toBeInTheDocument();
  });

  it("reconnects on load with stored credentials", async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "stored" }));
    const f = cloudflare([{ id: "a1", name: "Main" }]);
    render(<App />);
    expect(await screen.findByText("Main")).toBeInTheDocument();
    expect(new Headers(f.mock.calls[0]![1]?.headers).get("authorization")).toBe("Bearer stored");
  });

  it("drops stored credentials that Cloudflare now rejects", async () => {
    localStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "old" }));
    stubFetch(async () =>
      jsonRes({ success: false, errors: [{ code: 9109, message: "Invalid access token" }], messages: [], result: null }, 403),
    );
    render(<App />);
    expect(await screen.findByText("Cloudflare did not accept these credentials.")).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });

  it("keeps stored credentials when the re-check fails for a temporary reason", async () => {
    localStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "old" }));
    stubFetch(async () =>
      jsonRes({ success: false, errors: [{ code: "upstream_timeout", message: "Cloudflare did not answer within 30 seconds." }], messages: [], result: null }, 504),
    );
    render(<App />);
    expect(await screen.findByText("Could not check the credentials right now.")).toBeInTheDocument();
    expect(localStorage.getItem(KEY)).not.toBeNull();
    expect(screen.getByRole("checkbox", { name: "Remember on this device" })).toBeChecked();
  });
});
