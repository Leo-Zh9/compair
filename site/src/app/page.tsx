"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Brand } from "@/components/Brand";
import { openSetup, SetupDialog } from "@/components/Integration";
import { Revision } from "@/components/Revision";
import {
  readStudioPrefs,
  subscribeStudioTheme,
  writeStudioPrefs,
  type PersistedTheme,
} from "@/components/studio/studioPrefs";
import { seen } from "@/lib/analytics";
import { browserFormats, extensions, formatLabel } from "@/formats/registry";
import { softwareData } from "@/lib/discovery";
import { previewHref } from "@/lib/githubPreview";
import { asset } from "@/lib/paths";
import { DEFAULT_SAMPLE, DOCS_URL, SOURCE_URL } from "@/lib/site";
import "./home.css";

const studio = asset("/studio/");
const example = studio + "?sample=" + DEFAULT_SAMPLE;
const preview = asset(previewHref({
  repo: "Leo-Zh9/compair", pr: "6", run: "50407352971",
  base: "eafaae95b8683f4c4f6de52fd16fd4733c3cc0c1",
  head: "3bc2b97023d2e77eac808e07f5aa520f11a2f36c",
  files: ["arm.urdf", "mount.stl"].map(name => {
    const path = "examples/bench-arm/" + name;
    return { old: path, next: path };
  }),
  settings: { base: "mm", head: "mm", tolerance: 0.15 }, index: 1,
}));

const formatGroups = [
  { group: "cad", label: "CAD exports" },
  { group: "mesh", label: "3D meshes" },
  { group: "structured", label: "Robots and drawings" },
] as const;

function Arrow({ diagonal = false }) {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d={diagonal ? "M5 15 15 5M6 5h9v9" : "M3 10h14m-5-5 5 5-5 5"} />
    </svg>
  );
}

function IconSun() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="3" />
      <path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1" />
    </svg>
  );
}

function IconMoon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.2 9.6A5.4 5.4 0 0 1 6.4 2.8a5.4 5.4 0 1 0 6.8 6.8Z" />
    </svg>
  );
}

export default function Home() {
  const setup = useRef<HTMLDialogElement>(null);
  const [theme, setTheme] = useState<PersistedTheme>("light");
  const [prefsReady, setPrefsReady] = useState(false);
  const prevHtmlRef = useRef<{ bg: string; colorScheme: string; studioTheme: string | undefined } | null>(null);

  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next: PersistedTheme = current === "light" ? "dark" : "light";
      writeStudioPrefs({ theme: next });
      return next;
    });
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    // Preserve existing root links, including private view state in the fragment.
    if (["sample", "view", "change", "files", "preview"].some(key => params.has(key))) {
      location.replace(asset("/compare/") + location.search + location.hash);
    } else if (params.has("setup")) openSetup(setup);
    else seen("/");
  }, []);

  useEffect(() => {
    const html = document.documentElement;
    prevHtmlRef.current = {
      bg: html.style.backgroundColor,
      colorScheme: html.style.colorScheme,
      studioTheme: html.dataset.studioTheme,
    };
    setTheme(readStudioPrefs().theme);
    setPrefsReady(true);
    const unsub = subscribeStudioTheme(setTheme);
    return () => {
      unsub();
      const p = location.pathname;
      if (p !== "/" && p !== "/studio" && !p.startsWith("/studio/") && p !== "/compare" && !p.startsWith("/compare/")) {
        const prev = prevHtmlRef.current;
        if (prev) {
          html.style.backgroundColor = prev.bg;
          html.style.colorScheme = prev.colorScheme;
          if (prev.studioTheme === undefined) delete html.dataset.studioTheme;
          else html.dataset.studioTheme = prev.studioTheme;
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!prefsReady) return;
    const html = document.documentElement;
    html.dataset.studioTheme = theme;
    html.style.backgroundColor = theme === "dark" ? "#050505" : "#F4F3EE";
    html.style.colorScheme = theme;
  }, [prefsReady, theme]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() !== "t") return;
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      toggleTheme();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleTheme]);

  return (
    <div className="home" data-studio-theme={prefsReady ? theme : undefined}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareData).replace(/</g, "\\u003c") }}
      />
      <header className="home-bar">
        <div className="home-bar-inner">
          <Brand />
          <nav aria-label="Main navigation">
            <a href={studio + "?files=1"}>Compare</a>
            <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">GitHub</a>
            <a href={DOCS_URL + "README.md"} target="_blank" rel="noopener noreferrer">Docs</a>
            <button
              type="button"
              className="home-theme-btn"
              onClick={toggleTheme}
              aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
              title="Toggle theme (T)"
            >
              {theme === "light" ? <IconMoon /> : <IconSun />}
            </button>
          </nav>
        </div>
      </header>

      <main className="home-main">
        <section className="pitch">
          <div className="pitch-copy">
            <h1>Review changes<br />in 3D files.</h1>
            <p>Compare CAD and mesh revisions locally in your browser, or review changes on GitHub pull requests. Free and open source.</p>
            <div className="pitch-links">
              <a className="home-btn home-btn-primary" href={studio + "?files=1"}>
                Compare files <Arrow />
              </a>
              <a className="home-btn home-btn-secondary" href={example}>
                Explore sample <Arrow diagonal />
              </a>
            </div>
          </div>
          <Revision />
        </section>

        <section className="formats-band" aria-label="Supported formats">
          <span className="formats-label">Formats ({extensions.length} extensions)</span>
          <div className="formats-details">
            <dl className="formats-groups">
              {formatGroups.map(({ group, label }) => (
                <div key={group}>
                  <dt>{label}</dt>
                  <dd>{browserFormats.filter((format) => format.group === group).map(formatLabel).join(" · ")}</dd>
                </div>
              ))}
            </dl>
            <p>Compare CAD or meshes in the workbench, or use <a href={asset("/compare/") + "?files=1"}>Advanced compare</a> for two models, two robot descriptions or two DXF drawings. Choose self-contained exports; unpack ordinary archives first. Browser 3D checks use tessellated and sampled surfaces; exact STEP verification is available through the CLI and GitHub Action.</p>
            <p><a href={DOCS_URL + "formats.md"} target="_blank" rel="noopener noreferrer">Format details and comparison limits</a></p>
          </div>
        </section>

        <section className="spread" id="github" aria-labelledby="git-title">
          <div className="spread-copy">
            <h2 id="git-title">Pull request reviews.</h2>
            <p>Updates one PR comment with changed measurements.</p>
            <button
              type="button"
              className="home-btn home-btn-secondary"
              onClick={() => openSetup(setup)}
            >
              GitHub setup <Arrow />
            </button>
          </div>
          <div className="pr-example">
            <div className="pr-heading">
              <svg width="16" height="16" viewBox="0 0 18 18" stroke="currentColor" strokeWidth="1.5" fill="none" aria-hidden="true">
                <circle cx="4" cy="4" r="2" />
                <circle cx="4" cy="14" r="2" />
                <circle cx="14" cy="14" r="2" />
                <path d="M4 6v6m10 0V7q0-3-3-3H9m3-3L9 4l3 3" />
              </svg>
              <span>Robot arm</span>
              <span className="pr-number">PR #6</span>
            </div>
            <table>
              <caption>Selected changes in mount.stl and arm.urdf</caption>
              <thead>
                <tr>
                  <th>Change</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>Mount surface area</th>
                  <td>14,660.72 mm²</td>
                  <td>14,761.44 mm²</td>
                </tr>
                <tr>
                  <th>Forearm visual length</th>
                  <td>200 mm</td>
                  <td>280 mm</td>
                </tr>
                <tr>
                  <th>Forearm mass</th>
                  <td>0.60 kg</td>
                  <td>0.82 kg</td>
                </tr>
                <tr>
                  <th>Elbow upper limit</th>
                  <td>1.57 rad</td>
                  <td>1.20 rad</td>
                </tr>
              </tbody>
            </table>
            <div className="pr-footer">
              <a href={preview}>Open pull request review <Arrow diagonal /></a>
            </div>
          </div>
        </section>
      </main>

      <footer className="home-footer">
        <div className="home-footer-inner">
          <nav aria-label="Footer links">
            <a href={DOCS_URL + "README.md"} target="_blank" rel="noopener noreferrer">Documentation</a>
            <a href={DOCS_URL + "formats.md"} target="_blank" rel="noopener noreferrer">Formats</a>
            <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">GitHub</a>
            <a href={SOURCE_URL + "/blob/main/LICENSE"} target="_blank" rel="noopener noreferrer">MIT License</a>
          </nav>
          <a className="home-footer-mail" href="mailto:leo.zhang@outlook.com">leo.zhang@outlook.com</a>
        </div>
      </footer>

      <SetupDialog setup={setup} />
    </div>
  );
}
