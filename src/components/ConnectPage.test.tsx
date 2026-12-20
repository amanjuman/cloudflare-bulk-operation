import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConnectPage } from "./ConnectPage";

describe("ConnectPage", () => {
  it("introduces every page of the app and how changes are made", () => {
    render(<ConnectPage onConnected={vi.fn()} />);
    const tiles = within(screen.getByRole("list", { name: "What it does" })).getAllByRole("listitem").map((li) => li.querySelector("strong")!.textContent);
    expect(tiles).toEqual(["Domains", "DNS", "DMARC", "SSL/TLS", "Redirects", "Email Sending"]);
    expect(screen.getByText(/copy one domain's DNS to another/i)).toBeInTheDocument();
    expect(screen.getByText(/same nameservers/i)).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "How it works" })).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("img", { name: /Email Sending/ })).toBeInTheDocument();
  });

  it("enables Connect only once a non-blank token is typed", async () => {
    const user = userEvent.setup();
    render(<ConnectPage onConnected={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Connect" });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText("Cloudflare API token"), "   ");
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText("Cloudflare API token"), "abc");
    expect(button).toBeEnabled();
  });

  it("needs both e-mail and key in Global API key mode", async () => {
    const user = userEvent.setup();
    render(<ConnectPage onConnected={vi.fn()} />);
    await user.click(screen.getByRole("radio", { name: "E-mail + Global API key" }));
    const button = screen.getByRole("button", { name: "Connect" });
    await user.type(screen.getByLabelText("Cloudflare account e-mail"), "me@x.y");
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText("Global API key"), "k");
    expect(button).toBeEnabled();
  });

  it("lists the token permissions and offers prefilled token links that send no referrer", () => {
    render(<ConnectPage onConnected={vi.fn()} />);
    expect(screen.getByText(/Account Settings: Read/)).toBeInTheDocument();
    for (const name of [/Create a user token/, /Create an account token/]) {
      const link = screen.getByRole("link", { name });
      expect(link.getAttribute("href")).toMatch(/^https:\/\/dash\.cloudflare\.com\//);
      expect(link).toHaveAttribute("rel", expect.stringContaining("noreferrer"));
    }
  });

  it("builds the token links from the operations the user picks, all by default", async () => {
    const user = userEvent.setup();
    render(<ConnectPage onConnected={vi.fn()} />);
    const picker = screen.getByRole("group", { name: "What will you use this token for?" });
    for (const name of ["DNS records & DMARC records", "Redirects", "SSL/TLS & DMARC Management"]) expect(within(picker).getByRole("checkbox", { name: new RegExp(name.replace(/[/&]/g, ".")) })).toBeChecked();
    expect(within(picker).getByRole("checkbox", { name: /Domains/ })).toBeDisabled();
    await user.click(within(picker).getByRole("checkbox", { name: /Redirects/ }));
    const href = screen.getByRole("link", { name: /Create a user token/ }).getAttribute("href")!;
    expect(href).not.toContain("single_redirect");
    expect(href).toContain("dns");
    expect(screen.getByText(/Needs:/)).not.toHaveTextContent("Single Redirect");
  });

  it("says which expiry to set on Cloudflare for the chosen token lifetime", async () => {
    const user = userEvent.setup();
    render(<ConnectPage onConnected={vi.fn()} />);
    await user.selectOptions(screen.getByLabelText("Token lifetime"), "7d");
    expect(screen.getByText(/On Cloudflare's form, set the expiry/)).toBeInTheDocument();
    expect(screen.getByLabelText("Sign out after")).toHaveValue("7d");
    await user.selectOptions(screen.getByLabelText("Token lifetime"), "none");
    expect(screen.queryByText(/On Cloudflare's form, set the expiry/)).not.toBeInTheDocument();
  });

  it("starts with Remember on this device unticked", () => {
    render(<ConnectPage onConnected={vi.fn()} />);
    expect(screen.getByRole("checkbox", { name: "Remember on this device" })).not.toBeChecked();
  });
});
