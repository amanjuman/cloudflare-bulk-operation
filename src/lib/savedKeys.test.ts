import { beforeEach, describe, expect, it } from "vitest";
import { forgetSavedKey, listSavedKeys, saveKey, savedTagFor } from "./savedKeys";

beforeEach(() => localStorage.clear());

describe("saved keys", () => {
  it("keeps keys under a company name in this browser, sorted by name, replacing one with the same name", () => {
    saveKey("Zeta Ltd", { kind: "token", token: " t1 " });
    saveKey("acme", { kind: "key", email: "a@acme.test", key: "k1" });
    saveKey("ACME ", { kind: "token", token: "t2" });
    const list = listSavedKeys();
    expect(list.map((k) => k.tag)).toEqual(["ACME", "Zeta Ltd"]);
    expect(list[0]!.credentials).toEqual({ kind: "token", token: "t2" });
    expect(list[1]!.credentials).toEqual({ kind: "token", token: "t1" });
  });

  it("finds the company name of the credentials in use, and forgets one", () => {
    saveKey("Acme", { kind: "token", token: "t1" });
    saveKey("Beta", { kind: "token", token: "t2" });
    expect(savedTagFor({ kind: "token", token: "t2" })).toBe("Beta");
    expect(savedTagFor({ kind: "token", token: "nope" })).toBeUndefined();
    forgetSavedKey("Acme");
    expect(listSavedKeys().map((k) => k.tag)).toEqual(["Beta"]);
  });

  it("ignores broken or tampered storage", () => {
    localStorage.setItem("cfbm.savedKeys", "{not json");
    expect(listSavedKeys()).toEqual([]);
    localStorage.setItem("cfbm.savedKeys", JSON.stringify([{ tag: "x", credentials: { kind: "token" } }, { tag: "", credentials: { kind: "token", token: "t" } }, { tag: "ok", credentials: { kind: "token", token: "t" } }]));
    expect(listSavedKeys().map((k) => k.tag)).toEqual(["ok"]);
  });
});
