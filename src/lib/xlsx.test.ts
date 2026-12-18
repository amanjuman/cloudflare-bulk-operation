import { describe, expect, it } from "vitest";
import { crc32, toXlsx } from "./xlsx";

const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe("xlsx", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("writes a zip with the workbook parts and escaped inline strings", () => {
    const bytes = toXlsx(["Domain", "Count"], [["a&b<c>.com", "3"], ["=cmd", "x"]]);
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const s = text(bytes);
    for (const part of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml"]) {
      expect(s).toContain(part);
    }
    expect(s).toContain("a&amp;b&lt;c&gt;.com");
    expect(s).toContain('<c r="B2"><v>3</v></c>');
    expect(s).toContain('<c r="A3" t="inlineStr"><is><t xml:space="preserve">=cmd</t></is></c>');
  });
});
