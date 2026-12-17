"use client";

import { useState } from "react";

const workflow = `name: CAD review
on:
  pull_request:
    paths:
      - "**/*.step"
      - "**/*.stp"
      - "**/*.STEP"
      - "**/*.STP"
permissions:
  contents: read
  pull-requests: write
jobs:
  cad-review:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
          lfs: true
      - uses: Leo-Zh9/datum@v0.4.0`;

export function Integration() {
  const [copyStatus, setCopyStatus] = useState("");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(workflow);
      setCopyStatus("Copied");
    } catch {
      setCopyStatus("Copy failed");
    }
  };

  return (
    <section id="github-action" className="scroll-mt-8 grid gap-8 border-t border-line py-12 sm:py-16 lg:grid-cols-[.72fr_1fr] lg:gap-16 lg:py-20">
      <div className="max-w-lg">
        <p className="text-xs font-medium tracking-[.18em] text-muted">ONE WORKFLOW FILE</p>
        <h2 className="mt-4 text-3xl font-medium leading-tight tracking-[-.055em] sm:text-4xl">
          The review starts in GitHub.
        </h2>
        <p className="mt-4 max-w-md text-base leading-relaxed text-muted">
          Add this file once. Each STEP pull request gets a readable job summary and a downloadable report.
        </p>
        <ol className="mt-7 space-y-3 text-sm text-muted">
          <li className="flex gap-3"><span className="font-mono text-faint">01</span><span>Create <code className="text-white">.github/workflows/cad-review.yml</code></span></li>
          <li className="flex gap-3"><span className="font-mono text-faint">02</span><span>Paste, commit, and open a STEP pull request</span></li>
          <li className="flex gap-3"><span className="font-mono text-faint">03</span><span>Review changes in GitHub; no CAD upload to Datum</span></li>
        </ol>
        <p className="mt-6 border-l border-white/60 pl-3 text-sm text-faint">
          Report-only by default. Add a merge rule when your team is ready.
        </p>
      </div>

      <div className="min-w-0 border border-line-strong bg-black">
        <div className="flex items-center justify-between border-b border-line px-4 py-3 sm:px-5">
          <span className="min-w-0 truncate font-mono text-xs text-muted">.github/workflows/cad-review.yml</span>
          <button type="button" className="btn btn-secondary min-h-8 px-3 text-xs" onClick={copy}>
            {copyStatus || "Copy"}
          </button>
          <span className="sr-only" role="status" aria-live="polite">{copyStatus}</span>
        </div>
        <pre className="overflow-x-auto px-4 py-4 text-xs leading-6 text-white sm:px-5 sm:py-5 sm:text-sm"><code>{workflow}</code></pre>
        <div className="border-t border-line px-4 py-3 text-xs leading-relaxed text-faint sm:px-5">
          Git LFS is enabled. STEP files stay in the runner; reports stay with the GitHub run.
        </div>
      </div>
    </section>
  );
}
