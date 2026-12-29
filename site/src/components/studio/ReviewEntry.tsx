"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Brand } from "@/components/Brand";
import { WorkbenchIntro } from "@/components/WorkbenchIntro";
import type { Settings } from "@/formats/settings";
import { githubLink } from "@/lib/review";
import { exactSample } from "@/lib/samples";
import { resolveReviewEntry, type ReviewEntry as Entry } from "@/lib/reviewEntry";
import { readStudioPrefs, type PersistedTheme } from "./studioPrefs";
import "./studio.css";

const Studio = dynamic(() => import("./StudioApp").then(m => m.StudioApp));
const Pair = dynamic(() => import("../app/CompareApp").then(m => m.CompareApp));

export function ReviewEntry() {
  const [entry, setEntry] = useState<Entry | null>(null);
  // Unset until it is read: the attribute that the page sets before this renders decides the colours.
  const [theme, setTheme] = useState<PersistedTheme>();
  // Studio passes a pair on to the two-file reader and waits underneath it.
  const [passed, setPassed] = useState<{ files: { base: File; head: File }; settings?: Settings }>();
  const [away, setAway] = useState(false);
  const left = useRef(""); // the Studio address to go back to
  const pull = useRef(""); // the pull request that a job summary linked from
  const openPair = useCallback((files: { base: File; head: File }, settings?: Settings) => {
    const source = pull.current && "#" + new URLSearchParams({ source: pull.current });
    left.current = window.location.href;
    window.history.pushState(null, "", "?review=pair&files=1" + source);
    setPassed({ files, settings });
    setAway(true);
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
    // Back and Forward move between Studio and the reader above it.
    const follow = () => {
      const reader = new URLSearchParams(location.search).get("review") === "pair";
      // After a reload only the address of the other one is left, so load it.
      if (entry?.mode === "studio" ? reader && !passed : entry?.mode === "pair" && !reader) location.reload();
      else setAway(reader);
    };
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, [entry?.mode, passed]);

  useEffect(() => {
    if (entry?.mode !== "studio" && entry?.mode !== "error") return;
    // A different pinned fragment in this tab is a new public review. Local
    // fragments do not identify files and must never reload an installed pair.
    const follow = () => {
      const q = new URLSearchParams(location.search);
      // Going back to where Studio was left changes the fragment too.
      if (!q.has("preview") || q.get("review") === "pair" || location.href === left.current) return;
      const next = resolveReviewEntry(location.search, location.hash, name => !!exactSample(name));
      if (next.mode === "error") setEntry(next);
      else location.reload();
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [entry?.mode]);

  if (entry?.mode === "studio") return (
    <>
      <Studio away={away} onPair={openPair} linkedPull={pull.current} />
      {away && <Pair canonical initialFiles={passed?.files} initialSettings={passed?.settings}
        onCompared={(files, settings) => setPassed({ files, settings })} />}
    </>
  );
  if (entry?.mode === "pair") return <Pair canonical />;
  return (
    <div className="studio-root studio-entry" data-studio-theme={theme}>
      <header className="studio-topbar"><Brand /></header>
      <main className="studio-stage-loading row-start-2 p-4!">
        {entry?.mode === "error" ? (
          <div className="studio-stage-fallback-card studio-surface-bar" role="alert">
            <strong>{entry.message}</strong>
            <span>Open a current review or choose files to compare.</span>
            <a className="studio-primary-btn" href="?files=1">Choose files</a>
            <Link href="/">Return home</Link>
          </div>
        ) : (
          <div className="studio-stage-fallback-card studio-stage-empty studio-surface-bar">
            <WorkbenchIntro />
            <div className="studio-loading-pill noscript:hidden!" role="status">Opening review…</div>
          </div>
        )}
      </main>
    </div>
  );
}
