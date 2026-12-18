import { describe, expect, it } from "vitest";
import { toCsv , toTsv } from "./csv";

describe("toCsv", () => {
  it("writes a header and quotes fields with commas, quotes or line breaks", () => {
    expect(toCsv(["a", "b"], [["x,y", 'say "hi"'], ["line\nbreak", "plain"]])).toBe(
      'a,b\n"x,y","say ""hi"""\n"line\nbreak",plain\n',
    );
  });

  it("neutralises cells a spreadsheet would run as a formula", () => {
    expect(toCsv(["v"], [["=1+1"], ["+x"], ["-x"], ["@x"], ["\tx"], ["ok-1"]])).toBe("v\n'=1+1\n'+x\n'-x\n'@x\n'\tx\nok-1\n");
  });
});

describe("toTsv (clipboard)", () => {
  it("neutralises formulas and keeps tabs and newlines inside a value from breaking columns", () => {
    expect(toTsv([["a", "b"], ["=HYPERLINK(\"x\")", "one\ttwo\nthree"]])).toBe("a\tb\n'=HYPERLINK(\"x\")\tone two three");
  });
});
