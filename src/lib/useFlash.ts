import { useEffect, useRef, useState } from "react";

export type Flash = { key: string; message: string; ok: boolean };

/** Short-lived feedback after a button press: which button, a message, success or not. */
export function useFlash(ms = 2500) {
  const [flash, setFlash] = useState<Flash | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function show(key: string, message: string, ok = true) {
    clearTimeout(timer.current);
    setFlash({ key, message, ok });
    timer.current = setTimeout(() => setFlash(null), ms);
  }
  return { flash, show, done: (key: string) => flash?.key === key && flash.ok };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
