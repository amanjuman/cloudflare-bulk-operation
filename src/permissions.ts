/** Token permissions the app needs, as named on Cloudflare's token page. */
export const TOKEN_PERMISSIONS = [
  "Account Settings: Read",
  "Zone: Edit",
  "DNS: Edit",
  "Single Redirect: Edit",
  "Zone Settings: Edit",
];

export const TOKEN_PAGE_URL = "https://dash.cloudflare.com/profile/api-tokens";
/** Set to the public repo's README "#deploy-your-own-copy" anchor once the GitHub repo exists. */
export const DEPLOY_OWN_COPY_URL = "";

const TOKEN_NAME = "CF Bulk Manager";

/**
 * User-token template (Cloudflare "template URL"): all accounts, all zones. User templates only
 * take short keys and silently drop unknown ones; Single Redirect has no documented short key,
 * so two likely names are listed. The permission check after connecting catches anything missing.
 */
const USER_KEYS = [
  { key: "account_settings", type: "read" },
  { key: "zone", type: "edit" },
  { key: "dns", type: "edit" },
  { key: "single_redirect", type: "edit" },
  { key: "dynamic_url_redirects", type: "edit" },
  { key: "zone_settings", type: "edit" },
];

/**
 * Account-token template: exact permission group IDs (Account Settings Read, Zone Write, DNS Write,
 * Dynamic URL Redirects Write = Single Redirect, Zone Settings Write), read from Cloudflare's
 * permission group list on 2026-12-18. The dashboard asks which account when the user has several.
 */
const ACCOUNT_IDS = [
  "c1fde68c7bcc44588cbb6ddbc16d6480",
  "e6d2666161e84845a636613608cee8d5",
  "4755a26eedb94da69e1066d98aa820be",
  "74e1036f577a48528b78d2413b40538d",
  "3030687196b94b638145a3953da2b699",
].map((key) => ({ key, type: "edit" }));

const q = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");

export const USER_TOKEN_TEMPLATE_URL =
  "https://dash.cloudflare.com/profile/api-tokens?" +
  q({ permissionGroupKeys: JSON.stringify(USER_KEYS), accountId: "*", zoneId: "all", name: TOKEN_NAME });

export const ACCOUNT_TOKEN_TEMPLATE_URL =
  "https://dash.cloudflare.com/?to=/:account/api-tokens&" + q({ permissionGroupKeys: JSON.stringify(ACCOUNT_IDS), name: TOKEN_NAME });
