"use client";

import { useState } from "react";

const workflow = `name: CAD review
on:
  pull_request:
    paths: ["**/*.step", "**/*.stp", "**/*.STEP", "**/*.STP"]
permissions:
  contents: read
  pull-requests: write
jobs:
  datum:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
        with: { fetch-depth: 0, lfs: true }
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
    <section id="github-action" className="grid gap-8 border-t border-line py-12 sm:py-16 lg:grid-cols-[.72fr_1fr] lg:gap-16 lg:py-20">
      <div className="max-w-lg">
        <p className="text-xs font-medium tracking-[.18em] text-muted">GITHUB ACTION</p>
        <h2 className="mt-4 text-3xl font-medium leading-tight tracking-[-.055em] sm:text-4xl">
          Put the revision in the pull request.
        </h2>
        <p className="mt-4 max-w-md text-base leading-relaxed text-muted">
          Add one workflow. Every STEP change gets a readable summary and a downloadable report.
        </p>
        <p className="mt-6 border-l border-white/60 pl-3 text-sm text-faint">
          Starts in report-only mode. Add a merge rule when your team is ready.
        </p>
      </div>

      <div className="min-w-0 border border-line-strong bg-black">
        <div className="flex items-center justify-between border-b border-line px-4 py-3 sm:px-5">
          <span className="font-mono text-xs text-muted">.github/workflows/cad-review.yml</span>
          <button type="button" className="btn btn-secondary min-h-8 px-3 text-xs" onClick={copy}>
            {copyStatus || "Copy workflow"}
          </button>
          <span className="sr-only" role="status" aria-live="polite">{copyStatus}</span>
        </div>
        <pre className="overflow-x-auto px-4 py-4 text-xs leading-6 text-white sm:px-5 sm:py-5 sm:text-sm"><code>{workflow}</code></pre>
        <div className="border-t border-line px-4 py-3 text-xs leading-relaxed text-faint sm:px-5">
          Git LFS checkout is enabled. The report stays with the GitHub run.
        </div>
      </div>
    </section>
  );
}
