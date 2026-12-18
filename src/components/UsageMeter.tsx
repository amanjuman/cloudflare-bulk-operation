import { useEffect, useSyncExternalStore } from "react";
import { startUsageTicker, USAGE_LIMIT, usageStore } from "../lib/usage";

const WARN_AT = 1000;

export function UsageMeter() {
  const n = useSyncExternalStore(usageStore.subscribe, usageStore.get);
  useEffect(() => startUsageTicker(), []);
  return (
    <div className={`meter${n >= WARN_AT ? " warn" : ""}`} title="Cloudflare API calls from this browser in the last 5 minutes">
      <span>API</span>
      <progress max={USAGE_LIMIT} value={Math.min(n, USAGE_LIMIT)} aria-label="Cloudflare API calls in the last 5 minutes" />
      <span>{n.toLocaleString("en-US")} / {USAGE_LIMIT.toLocaleString("en-US")}</span>
    </div>
  );
}
