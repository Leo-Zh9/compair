"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Brand } from "@/components/Brand";
import { readStudioPrefs, type PersistedTheme } from "@/components/studio/studioPrefs";
import "@/components/studio/studio.css";

export function MissingPage() {
  // No page sets the colours at an unknown address, so this reads the saved choice.
  const [theme, setTheme] = useState<PersistedTheme>();
  useEffect(() => setTheme(readStudioPrefs().theme), []);
  return (
    <div className="studio-root studio-entry studio-entry-message" data-studio-theme={theme}>
      <header className="studio-topbar"><Brand /></header>
      <main className="studio-stage-loading row-start-2 p-4!">
        <div className="studio-stage-fallback-card studio-surface-bar">
          <strong>This page could not be found.</strong>
          <span>Open a sample review or choose files to compare.</span>
          <Link className="studio-primary-btn" href="/studio/?files=1">Choose files</Link>
          <Link href="/">Return home</Link>
        </div>
      </main>
    </div>
  );
}
