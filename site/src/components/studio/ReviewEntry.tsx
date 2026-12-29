"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Brand } from "@/components/Brand";
import { githubLink } from "@/lib/review";
import { exactSample } from "@/lib/samples";
import { resolveReviewEntry, type ReviewEntry as Entry } from "@/lib/reviewEntry";
import { readStudioPrefs, type PersistedTheme } from "./studioPrefs";
import "./studio.css";

const Studio = dynamic(() => import("./StudioApp").then(m => m.StudioApp));
const Pair = dynamic(() => import("../app/CompareApp").then(m => m.CompareApp));

export function ReviewEntry() {
  const [entry, setEntry] = useState<Entry | null>(null);
  const [theme, setTheme] = useState<PersistedTheme>("light");
  const [files, setFiles] = useState<{ base: File; head: File }>();
  // Studio passes on the files that only the two-file reader can read.
  const pull = useRef(""); // the pull request that a job summary linked from
  const openPair = useCallback((pair: { base: File; head: File }) => {
    const source = pull.current && "#" + new URLSearchParams({ source: pull.current });
    window.history.replaceState(window.history.state, "", "?review=pair&files=1" + source);
    setFiles(pair);
    setEntry({ mode: "pair" });
  }, []);
  useEffect(() => {
    setTheme(readStudioPrefs().theme);
    const address = new URL(window.location.href);
    pull.current = githubLink(new URLSearchParams(address.hash.slice(1)).get("source") ?? "");
    const resolved = resolveReviewEntry(address.search, address.hash, name => !!exactSample(name));
    if (resolved.mode === "pair" && address.searchParams.get("review") !== "pair") {
      address.searchParams.set("review", "pair");
      window.history.replaceState(window.history.state, "", address);
    }
    setEntry(resolved);
  }, []);

  useEffect(() => {
    if (entry?.mode !== "studio" && entry?.mode !== "error") return;
    // A different pinned fragment in this tab is a new public review. Local
    // fragments do not identify files and must never reload an installed pair.
    const follow = () => {
      if (!new URLSearchParams(location.search).has("preview")) return;
      const next = resolveReviewEntry(location.search, location.hash, name => !!exactSample(name));
      if (next.mode === "error") setEntry(next);
      else location.reload();
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [entry?.mode]);

  if (entry?.mode === "studio") return <Studio onPair={openPair} linkedPull={pull.current} />;
  if (entry?.mode === "pair") return <Pair canonical initialFiles={files} />;
  return (
    <div className="studio-root studio-entry" data-studio-theme={theme}>
      <header className="studio-topbar"><Brand /></header>
      <main className="studio-stage-loading">
        {entry?.mode === "error" ? (
          <div className="studio-stage-fallback-card studio-surface-bar" role="alert">
            <strong>{entry.message}</strong>
            <span>Open a current review or choose files to compare.</span>
            <a className="studio-primary-btn" href="?files=1">Choose files</a>
            <Link href="/">Return home</Link>
          </div>
        ) : <div className="studio-loading-pill studio-surface-bar" role="status">Opening review…</div>}
      </main>
    </div>
  );
}
