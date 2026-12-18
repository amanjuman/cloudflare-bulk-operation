import { describe, expect, it } from "vitest";
import { ACCOUNT_TOKEN_TEMPLATE_URL, accountTokenUrl, ALL_SCOPES, USER_TOKEN_TEMPLATE_URL, userTokenUrl } from "./permissions";

const keys = (url: string) => (JSON.parse(new URL(url.replace("/?to=/:account/api-tokens&", "/x?")).searchParams.get("permissionGroupKeys")!) as { key: string; type: string }[]).map((k) => `${k.key}:${k.type}`);

describe("token links for chosen operations", () => {
  it("always includes account read and zone access, plus only the chosen operations", () => {
    expect(keys(userTokenUrl(["redirects"]))).toEqual(["account_settings:read", "zone:edit", "single_redirect:edit", "dynamic_url_redirects:edit"]);
    expect(keys(userTokenUrl([]))).toEqual(["account_settings:read", "zone:edit"]);
    expect(keys(accountTokenUrl(["dns", "settings"]))).toEqual([
      "c1fde68c7bcc44588cbb6ddbc16d6480:edit", "e6d2666161e84845a636613608cee8d5:edit", "4755a26eedb94da69e1066d98aa820be:edit", "3030687196b94b638145a3953da2b699:edit",
    ]);
  });

  it("with every operation chosen, matches the default links", () => {
    expect(userTokenUrl(ALL_SCOPES)).toBe(USER_TOKEN_TEMPLATE_URL);
    expect(accountTokenUrl(ALL_SCOPES)).toBe(ACCOUNT_TOKEN_TEMPLATE_URL);
  });
});
