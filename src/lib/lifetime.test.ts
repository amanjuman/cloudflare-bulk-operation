import { describe, expect, it } from "vitest";
import { signOutAt, timeLeft } from "./lifetime";

const now = new Date(2026, 11, 18, 22, 0).getTime(); // 18 Dec 2026, 22:00 local

describe("token lifetime", () => {
  it("signs out after the chosen time, or never", () => {
    expect(signOutAt("1h", now)).toBe(now + 3_600_000);
    expect(signOutAt("7d", now)).toBe(now + 7 * 86_400_000);
    expect(signOutAt("none", now)).toBeUndefined();
  });

  it("says how long is left in words", () => {
    expect(timeLeft(now + 59 * 60_000 + 10_000, now)).toBe("59 min");
    expect(timeLeft(now + 30_000, now)).toBe("less than a minute");
    expect(timeLeft(now + 3 * 3_600_000 + 60_000, now)).toBe("3 h");
    expect(timeLeft(now + 6 * 86_400_000 + 3_600_000, now)).toBe("6 days");
  });
});
