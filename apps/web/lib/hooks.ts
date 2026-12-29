"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ApiError, RevisionSnapshot } from "./contracts";

export type Fetched<T> =
  | { status: "idle" | "loading"; data: T | null; error: null }
  | { status: "ok"; data: T; error: null }
  | { status: "error"; data: T | null; error: ApiError };

// GET a JSON resource. Each new url aborts the previous request, and a response
// that arrives for an outdated url is dropped.
export function useJson<T>(url: string | null, reloadKey: unknown = 0): Fetched<T> {
  const [state, setState] = useState<Fetched<T>>({ status: "idle", data: null, error: null });
  const current = useRef<string | null>(null);
  useEffect(() => {
    current.current = url;
    if (!url) {
      setState({ status: "idle", data: null, error: null });
      return;
    }
    const ctrl = new AbortController();
    setState((s) => ({ status: "loading", data: s.data, error: null }));
    fetch(url, { signal: ctrl.signal, cache: "no-store" })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (current.current !== url || ctrl.signal.aborted) return;
        if (!res.ok) {
          const error: ApiError = body?.code ? body : { code: `http_${res.status}`, message: res.statusText };
          setState({ status: "error", data: null, error });
        } else {
          setState({ status: "ok", data: body as T, error: null });
        }
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted || current.current !== url) return;
        setState({ status: "error", data: null, error: { code: "network", message: String(e) } });
      });
    return () => ctrl.abort();
  }, [url, reloadKey]);
  return state;
}

export interface StreamState {
  snapshot: RevisionSnapshot | null;
  connected: boolean;
  lastEvent: string | null;
}

// Live revision state from the analysis service. Every event is followed by a full
// snapshot, so after a reconnect the newest snapshot is the whole truth.
export function useRevisionStream(revisionId: number | null): StreamState {
  const [state, setState] = useState<StreamState>({ snapshot: null, connected: false, lastEvent: null });
  useEffect(() => {
    if (revisionId === null) return;
    const es = new EventSource(`/api/revisions/${revisionId}/stream`);
    let closed = false;
    const onSnapshot = (e: MessageEvent) => {
      try {
        const snapshot = JSON.parse(e.data) as RevisionSnapshot;
        if (snapshot.revision_id !== revisionId) return;
        setState((s) => ({ ...s, snapshot, connected: true }));
      } catch {}
    };
    es.addEventListener("snapshot", onSnapshot);
    es.onopen = () => !closed && setState((s) => ({ ...s, connected: true }));
    es.onerror = () => !closed && setState((s) => ({ ...s, connected: false }));
    // Pipeline events carry dotted names; listen for the ones the service emits.
    const names = [
      "revision.uploaded",
      "geometry.extracted",
      "revision.imported",
      "revision.failed",
      "changes.identified",
      "review.required",
      "analysis.completed",
      "analysis.failed",
    ];
    const onEvent = (e: MessageEvent) => !closed && setState((s) => ({ ...s, lastEvent: e.type }));
    for (const n of names) es.addEventListener(n, onEvent);
    return () => {
      closed = true;
      es.close();
    };
  }, [revisionId]);
  return state;
}

const listeners = new Set<() => void>();

export function useLocalStorage(key: string, fallback = ""): [string, (v: string) => void] {
  const value = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      window.addEventListener("storage", cb);
      return () => {
        listeners.delete(cb);
        window.removeEventListener("storage", cb);
      };
    },
    // Values saved before the rename are under "datum." keys.
    () => window.localStorage.getItem(key) ?? window.localStorage.getItem(key.replace("compair.", "datum.")) ?? fallback,
    () => fallback,
  );
  const set = (v: string) => {
    window.localStorage.setItem(key, v);
    listeners.forEach((l) => l());
  };
  return [value, set];
}
