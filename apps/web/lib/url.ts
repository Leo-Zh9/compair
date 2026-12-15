"use client";
import { useEffect } from "react";

// Mirrors interaction state into the query string without a navigation, so a reload
// or a shared link restores it.
export function useQuerySync(values: Record<string, string | null>) {
  const serial = JSON.stringify(values);
  useEffect(() => {
    const url = new URL(window.location.href);
    for (const [k, v] of Object.entries(JSON.parse(serial) as Record<string, string | null>)) {
      if (v === null) url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url.href);
  }, [serial]);
}
