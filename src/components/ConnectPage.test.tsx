import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConnectPage } from "./ConnectPage";

describe("ConnectPage", () => {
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

  it("starts with Remember on this device unticked", () => {
    render(<ConnectPage onConnected={vi.fn()} />);
    expect(screen.getByRole("checkbox", { name: "Remember on this device" })).not.toBeChecked();
  });
});
