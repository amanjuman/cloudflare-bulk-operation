import { beforeEach, describe, expect, it } from "vitest";
import { clearCredentials, loadCredentials, saveCredentials } from "./credentials";

const KEY = "cfbm.credentials";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});

describe("browser credential storage", () => {
  it("keeps credentials for the tab only by default", () => {
    saveCredentials({ kind: "token", token: "t" }, false);
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(loadCredentials()).toEqual({ credentials: { kind: "token", token: "t" }, remember: false });
  });

  it("moves credentials to local storage when remembered, and back", () => {
    saveCredentials({ kind: "token", token: "t" }, false);
    saveCredentials({ kind: "token", token: "t" }, true);
    expect(localStorage.getItem(KEY)).not.toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(loadCredentials()?.remember).toBe(true);
    saveCredentials({ kind: "token", token: "t" }, false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("trims pasted whitespace and newlines", () => {
    saveCredentials({ kind: "token", token: " t\n" }, false);
    expect(loadCredentials()?.credentials).toEqual({ kind: "token", token: "t" });
    saveCredentials({ kind: "key", email: " me@x.y ", key: "\tk " }, false);
    expect(loadCredentials()?.credentials).toEqual({ kind: "key", email: "me@x.y", key: "k" });
  });

  it("clears both storages", () => {
    sessionStorage.setItem(KEY, "x");
    localStorage.setItem(KEY, "y");
    clearCredentials();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("ignores and removes malformed stored data", () => {
    localStorage.setItem(KEY, "{not json");
    expect(loadCredentials()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    sessionStorage.setItem(KEY, JSON.stringify({ kind: "token", token: "" }));
    expect(loadCredentials()).toBeNull();
  });
});

describe("sign-out time", () => {
  it("is stored with the credentials and wiped with them", () => {
    saveCredentials({ kind: "token", token: "t" }, false, 12345);
    expect(loadCredentials()).toEqual({ credentials: { kind: "token", token: "t" }, remember: false, signOutAt: 12345 });
    clearCredentials();
    expect(sessionStorage.getItem("cfbm.signOutAt")).toBeNull();
    saveCredentials({ kind: "token", token: "t" }, true);
    expect(loadCredentials()).toEqual({ credentials: { kind: "token", token: "t" }, remember: true });
  });
});
