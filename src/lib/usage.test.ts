import { beforeEach, describe, expect, it } from "vitest";
import { callsInWindow, recordCall, resetUsage, usageStore, USAGE_LIMIT } from "./usage";

beforeEach(() => resetUsage());

describe("usage meter", () => {
  it("counts calls in the last five minutes", () => {
    recordCall(0);
    recordCall(0);
    recordCall(0);
    recordCall(200_000);
    expect(callsInWindow(250_000)).toBe(4);
    expect(callsInWindow(300_001)).toBe(1);
  });

  it("publishes the count to subscribers", () => {
    let seen = -1;
    const off = usageStore.subscribe(() => (seen = usageStore.get()));
    recordCall();
    expect(seen).toBe(1);
    off();
  });

  it("uses Cloudflare's 1,200 per 5 minutes limit", () => {
    expect(USAGE_LIMIT).toBe(1200);
  });
});
