import { render, screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { DataTable, type Column } from "./DataTable";
import { useFlash } from "../lib/useFlash";

type R = { id: string; name: string; type: string; ttl: number };
const ROWS: R[] = [
  { id: "1", name: "a.com", type: "A", ttl: 300 },
  { id: "2", name: "b.com", type: "MX", ttl: 1 },
  { id: "3", name: "c.org", type: "A", ttl: 3600 },
];
const COLS: Column<R>[] = [
  { key: "name", label: "Name", kind: "text" },
  { key: "type", label: "Type", kind: "choice", choices: ["A", "MX"] },
  { key: "ttl", label: "TTL", kind: "number" },
];

function Harness({ rows = ROWS, onShown }: { rows?: R[]; onShown?: (r: R[]) => void }) {
  const [sel, setSel] = useState(new Set<string>());
  const feedback = useFlash();
  return (
    <DataTable rows={rows} columns={COLS} rowId={(r) => r.id} selected={sel} onSelected={setSel} noun="record"
      searchPlaceholder="Search records" exportName="records" feedback={feedback} selectFromListKey="name" onShownChange={onShown} />
  );
}
const names = () => screen.getAllByRole("row").filter((r) => within(r).queryAllByRole("cell").length > 1).map((r) => within(r).getAllByRole("cell")[1]!.textContent);

describe("DataTable", () => {
  it("builds a filter with the filter editor and shows the count on the button", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Filter" }));
    const editor = screen.getByRole("dialog", { name: "Filter editor" });
    await user.click(within(editor).getByRole("button", { name: "+ Condition" }));
    await user.selectOptions(within(editor).getByRole("combobox", { name: "Column" }), "ttl");
    await user.selectOptions(within(editor).getByRole("combobox", { name: "Operator" }), "gt");
    await user.type(within(editor).getByLabelText("Value"), "200");
    expect(names()).toEqual(["a.com", "c.org"]);
    expect(screen.getByRole("button", { name: "Filter (1)" })).toBeInTheDocument();
    expect(screen.getByText(/Showing 2 of 3/)).toBeInTheDocument();
    await user.click(within(editor).getByRole("button", { name: "+ Group" }));
    await user.selectOptions(within(editor).getAllByRole("combobox", { name: "Group logic" })[1]!, "notOr");
    await user.click(within(editor).getByRole("button", { name: "Clear filter" }));
    expect(names()).toHaveLength(3);
  });

  it("selects exactly the shown rows, and Ctrl+A does the same", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByPlaceholderText("Search records"), ".com");
    await user.click(screen.getByRole("checkbox", { name: "Select all shown" }));
    expect(screen.getByText(/2 selected/)).toBeInTheDocument();
    await user.clear(screen.getByPlaceholderText("Search records"));
    fireEvent.keyDown(screen.getByRole("table"), { key: "a", ctrlKey: true });
    expect(screen.getByText(/3 selected/)).toBeInTheDocument();
  });

  it("selects rows from a pasted list and says which were not found", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Select from list" }));
    await user.type(screen.getByLabelText("One per line"), "A.com\nc.org\nmissing.net");
    await user.click(screen.getByRole("button", { name: "Select these" }));
    expect(screen.getByText(/2 selected/)).toBeInTheDocument();
    expect(screen.getByText(/Not found: missing.net/)).toBeInTheDocument();
  });

  it("hides and shows columns", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Columns" }));
    await user.click(screen.getByRole("checkbox", { name: "TTL" }));
    expect(screen.queryByRole("button", { name: /^TTL/ })).not.toBeInTheDocument();
  });

  it("groups by a column", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.selectOptions(screen.getByRole("combobox", { name: "Group by" }), "type");
    expect(screen.getByText("A (2)")).toBeInTheDocument();
    expect(screen.getByText("MX (1)")).toBeInTheDocument();
  });

  it("filters with the filter row under the headers", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Filter row" }));
    await user.type(screen.getByRole("textbox", { name: "Filter Type" }), "mx");
    expect(names()).toEqual(["b.com"]);
  });

  it("focuses search with /", async () => {
    render(<Harness />);
    fireEvent.keyDown(document.body, { key: "/" });
    expect(screen.getByPlaceholderText("Search records")).toHaveFocus();
  });

  it("renders only a window of rows when there are thousands", () => {
    const many = Array.from({ length: 10_000 }, (_, i) => ({ id: String(i), name: `d${i}.com`, type: "A", ttl: 1 }));
    render(<Harness rows={many} />);
    expect(screen.getAllByRole("row").length).toBeLessThan(200);
    expect(screen.getByText(/10000 records/)).toBeInTheDocument();
  });

  it("reports the rows shown to its parent", () => {
    const onShown = vi.fn();
    render(<Harness onShown={onShown} />);
    expect(onShown).toHaveBeenLastCalledWith(ROWS);
  });
});
