import type { Flash } from "../lib/useFlash";

export function FlashMessage({ flash }: { flash: Flash | null }) {
  return (
    <div className={`flash${flash ? (flash.ok ? " ok" : " bad") : ""}`} role="status" aria-label="Action result">
      {flash?.message ?? ""}
    </div>
  );
}
