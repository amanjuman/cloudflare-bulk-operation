import { describe, expect, it } from "vitest";
import { cloudflareAuthHeaders, readCredentials } from "../credentials";

const h = (o: Record<string, string>) => new Headers(o);

describe("readCredentials", () => {
  it("reads and trims a bearer token", () => {
    expect(readCredentials(h({ Authorization: "Bearer   abc  " }))).toEqual({ kind: "token", token: "abc" });
  });
  it("rejects a token with whitespace inside", () => {
    expect(readCredentials(h({ Authorization: "Bearer a b" }))).toBeNull();
  });
  it("rejects an empty bearer token", () => {
    expect(readCredentials(h({ Authorization: "Bearer " }))).toBeNull();
  });
  it("rejects a non-bearer Authorization header", () => {
    expect(readCredentials(h({ Authorization: "Basic abc" }))).toBeNull();
  });
  it("reads e-mail + global key, trimmed", () => {
    expect(readCredentials(h({ "X-Auth-Email": " me@x.y ", "X-Auth-Key": " k1 " }))).toEqual({
      kind: "key",
      email: "me@x.y",
      key: "k1",
    });
  });
  it("rejects an e-mail without @", () => {
    expect(readCredentials(h({ "X-Auth-Email": "me", "X-Auth-Key": "k1" }))).toBeNull();
  });
  it("rejects a missing key", () => {
    expect(readCredentials(h({ "X-Auth-Email": "me@x.y" }))).toBeNull();
  });
  it("returns null with no credentials", () => {
    expect(readCredentials(h({}))).toBeNull();
  });
  it("prefers the bearer token when both are sent", () => {
    expect(
      readCredentials(h({ Authorization: "Bearer t", "X-Auth-Email": "me@x.y", "X-Auth-Key": "k" })),
    ).toEqual({ kind: "token", token: "t" });
  });
});

describe("cloudflareAuthHeaders", () => {
  it("builds bearer auth for tokens", () => {
    expect(cloudflareAuthHeaders({ kind: "token", token: "t" })).toEqual({ Authorization: "Bearer t" });
  });
  it("builds e-mail/key auth for global keys", () => {
    expect(cloudflareAuthHeaders({ kind: "key", email: "me@x.y", key: "k" })).toEqual({
      "X-Auth-Email": "me@x.y",
      "X-Auth-Key": "k",
    });
  });
});
