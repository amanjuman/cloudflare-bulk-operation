import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { clearActivity } from "./lib/activity";
import { resetUsage } from "./lib/usage";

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
  it("connects with a token and shows the app shell", async () => {
    stubFetch(async () => accounts([{ id: "a1", name: "Main" }]));
    await connectWithToken();
    expect(await screen.findByText("Main")).toBeInTheDocument();
    for (const tab of ["Domains", "DNS", "Redirects"]) expect(screen.getByRole("tab", { name: tab })).toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("remembers on this device when ticked", async () => {
    stubFetch(async () => accounts([{ id: "a1", name: "Main" }]));
    await connectWithToken("tok", true);
    await screen.findByText("Main");
    expect(localStorage.getItem(KEY)).not.toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("shows the account count when the token sees several accounts", async () => {
    stubFetch(async () => accounts([{ id: "a1", name: "One" }, { id: "a2", name: "Two" }]));
    await connectWithToken();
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

  it("disconnects and wipes stored credentials", async () => {
    stubFetch(async () => accounts([{ id: "a1", name: "Main" }]));
    const user = await connectWithToken("tok", true);
    await user.click(await screen.findByRole("button", { name: "Disconnect" }));
    expect(await screen.findByRole("button", { name: "Connect" })).toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("lists calls in the Activity log, and Esc closes it", async () => {
    stubFetch(async () => accounts([{ id: "a1", name: "Main" }]));
    const user = await connectWithToken();
    await user.click(await screen.findByRole("button", { name: "Activity log" }));
    const drawer = screen.getByRole("dialog", { name: "Activity log" });
    expect(within(drawer).getByText("/api/accounts?page=1")).toBeInTheDocument();
    expect(within(drawer).getByText("200")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Activity log" })).not.toBeInTheDocument();
  });

  it("shows the usage meter", async () => {
    stubFetch(async () => accounts([{ id: "a1", name: "Main" }]));
    await connectWithToken();
    expect(await screen.findByText("1 / 1,200")).toBeInTheDocument();
  });

  it("reconnects on load with stored credentials", async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "stored" }));
    const f = stubFetch(async () => accounts([{ id: "a1", name: "Main" }]));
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
