"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Brand } from "@/components/Brand";
import { dropSetup, openSetup, SetupDialog, setupInAddress } from "@/components/Integration";
import { WorkbenchIntro } from "@/components/WorkbenchIntro";
import { asset } from "@/lib/paths";
import { entryError } from "@/lib/reviewEntry";
import { readStudioPrefs, type PersistedTheme } from "./studioPrefs";
import "./studio.css";

const Studio = dynamic(() => import("./StudioApp").then(m => m.StudioApp));

export function ReviewEntry() {
  const [error, setError] = useState<string | null>(); // unset until the address is read
  // Unset until it is read: the attribute that the page sets before this renders decides the colours.
  const [theme, setTheme] = useState<PersistedTheme>();
  const setup = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    setTheme(readStudioPrefs().theme);
    const studio = asset("/studio/");
    // Links to the earlier address keep everything behind it.
    if (location.pathname !== studio) window.history.replaceState(window.history.state, "", studio + location.search + location.hash);
    const q = new URLSearchParams(location.search);
    if (q.has("setup") && q.has("files")) dropSetup(); // the files window opens instead
    setError(entryError(location.search, location.hash));
  }, []);

  const read = error !== undefined;
  useEffect(() => {
    if (read && setupInAddress()) openSetup(setup);
  }, [read]);

  useEffect(() => {
    // A different pinned fragment in this tab is a new review. A local fragment
    // counts only if it names files, so an installed pair is never reloaded.
    const follow = () => {
      const q = new URLSearchParams(location.search), pair = new URLSearchParams(location.hash.slice(1)).has("pair");
      if (!q.has("preview") && !(q.has("files") && pair)) return;
      const next = entryError(location.search, location.hash);
      if (next) setError(next);
      else location.reload();
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  return (
    <>
      {error === null ? <Studio /> : (
        <div className={"studio-root studio-entry" + (error ? " studio-entry-message" : "")} data-studio-theme={theme}>
          <header className="studio-topbar"><Brand /></header>
          <main className="studio-stage-loading row-start-2 p-4!">
            {error ? (
              <div className="studio-stage-fallback-card studio-surface-bar" role="alert">
                <strong>{error}</strong>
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
      )}
      {read && <div className="studio-setup"><SetupDialog setup={setup} /></div>}
    </>
  );
}
