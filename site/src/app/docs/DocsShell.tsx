"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Brand } from "@/components/Brand";
import { readStudioPrefs, subscribeStudioTheme, writeStudioPrefs, type PersistedTheme } from "@/components/studio/studioPrefs";
import { fadeTheme } from "@/lib/themeFade";
import { asset } from "@/lib/paths";
import { SOURCE_URL } from "@/lib/site";
import { seen } from "@/lib/analytics";
import { useThemeKey } from "@/lib/useThemeKey";

export function DocsShell({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<PersistedTheme>("light");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setTheme(readStudioPrefs().theme);
    setReady(true);
    seen("/docs");
    return subscribeStudioTheme(setTheme);
  }, []);
  useEffect(() => {
    if (!ready) return;
    const html = document.documentElement;
    html.dataset.studioTheme = theme;
    html.style.backgroundColor = theme === "dark" ? "#050505" : "#F4F3EE";
    html.style.colorScheme = theme;
  }, [ready, theme]);
  function toggleTheme() {
    const next = theme === "light" ? "dark" : "light";
    fadeTheme(() => setTheme(next));
    writeStudioPrefs({ theme: next });
  }
  useThemeKey(toggleTheme);
  return (
    <div className="home docs" data-studio-theme={ready ? theme : undefined}>
      <a className="docs-skip" href="#docs-main">Skip to documentation</a>
      <header className="home-bar">
        <div className="home-bar-inner">
          <Brand />
          <nav aria-label="Main navigation">
            <a href={asset("/studio/?files=1")}>Compare</a>
            <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">GitHub</a>
            <a href={asset("/docs/")} aria-current="page">Docs</a>
            <button type="button" className="home-theme-btn" onClick={toggleTheme} aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"} data-tip="Toggle theme" data-key="T">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {theme === "light" ? <path d="M13.2 9.6A5.4 5.4 0 0 1 6.4 2.8a5.4 5.4 0 1 0 6.8 6.8Z" /> : <><circle cx="8" cy="8" r="3" /><path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1" /></>}
              </svg>
            </button>
          </nav>
        </div>
      </header>
      {children}
    </div>
  );
}
