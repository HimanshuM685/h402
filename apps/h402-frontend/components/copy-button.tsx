"use client";

import { useEffect, useRef, useState } from "react";
import { CopyIcon, CheckIcon } from "./icons";

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return (
    <button type="button" className="copy-button" aria-label={label} onClick={async () => {
      if (timer.current) clearTimeout(timer.current);
      try {
        await navigator.clipboard.writeText(value);
        setStatus("Copied");
      } catch {
        setStatus("Copy failed");
      }
      timer.current = setTimeout(() => setStatus(""), 1500);
    }}>
      {status === "Copied" ? <CheckIcon width="16" height="16" /> : <CopyIcon width="16" height="16" />}
      <span aria-live="polite">{status || "Copy"}</span>
    </button>
  );
}
