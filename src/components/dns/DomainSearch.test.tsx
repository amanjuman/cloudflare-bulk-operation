import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { DomainSearch } from "./DomainSearch";

const ZONES = Array.from({ length: 3000 }, (_, i) => ({ id: `z${i}`, name: `shop${i}-example.net` }));
function Harness() {
  const [v, setV] = useState("");
  return <><DomainSearch id="pick" label="Copy from" zones={ZONES} value={v} onChange={setV} /><output>{v}</output></>;
}

describe("DomainSearch", () => {
  it("shows no list until you type, then only matches, at most 50, best first", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await user.type(screen.getByRole("combobox", { name: "Copy from" }), "shop12");
    const opts = screen.getAllByRole("option");
    expect(opts).toHaveLength(50);
    expect(opts[0]).toHaveTextContent("shop12-example.net");
    expect(screen.getByText(/and 61 more: keep typing to narrow it down/)).toBeInTheDocument();
  });

  it("picks with the mouse, or with the arrow keys and Enter, and closes with Escape", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const box = screen.getByRole("combobox", { name: "Copy from" });
    await user.type(box, "shop2999");
    await user.click(screen.getByRole("option", { name: "shop2999-example.net" }));
    expect(screen.getByText("shop2999-example.net", { selector: "output" })).toBeInTheDocument();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await user.clear(box);
    await user.type(box, "shop7");
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(screen.getByText("shop70-example.net", { selector: "output" })).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, "shop1");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
