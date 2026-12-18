import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RunView } from "./RunView";

const controls = () => ({ pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), retryFailed: vi.fn() });

describe("RunView", () => {
  it("shows progress and pause/stop while running", async () => {
    const c = controls();
    render(<RunView state={{ running: true, paused: false, tasks: [
      { id: "1", label: "a", status: "done" }, { id: "2", label: "b", status: "running" }, { id: "3", label: "c", status: "waiting" },
    ] }} controls={c} onClose={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent("Working: 1 of 3 · 1 done · 0 failed");
    await userEvent.setup().click(screen.getByRole("button", { name: "Pause" }));
    expect(c.pause).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
  });

  it("summarises by group, lists failures with Cloudflare's reason, and offers retry", async () => {
    const c = controls();
    render(<RunView state={{ running: false, paused: false, tasks: [
      { id: "1", label: "a.com A", group: "Create", status: "done" },
      { id: "2", label: "b.com A", group: "Create", status: "failed", error: "Record already exists" },
      { id: "3", label: "c.com TXT", group: "Delete", status: "done" },
    ] }} controls={c} onClose={() => {}} />);
    expect(screen.getByText("Create: 1 · Delete: 1")).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Failures" })).toHaveTextContent("Record already exists");
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry failed" }));
    expect(c.retryFailed).toHaveBeenCalled();
  });
});
