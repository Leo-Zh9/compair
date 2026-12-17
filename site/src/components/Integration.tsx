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
    <section id="github-action" className="scroll-mt-8 border-t border-line py-12 sm:py-16 lg:py-20">
      <div className="mx-auto max-w-3xl">
        <p className="text-xs font-medium tracking-[.18em] text-muted">GITHUB ACTION</p>
        <h2 className="mt-4 max-w-2xl text-3xl font-medium leading-tight tracking-[-.055em] sm:text-4xl">
          Add one workflow. Review each STEP change in the pull request.
        </h2>
        <p className="mt-4 max-w-2xl text-base leading-relaxed text-muted">
          Datum compares the pull request with its base revision, then posts a summary and JSON report. It runs on GitHub Actions; STEP files are not uploaded to Datum.
        </p>
        <p className="mt-5 font-mono text-xs text-faint">
          1 · Add the workflow &nbsp; 2 · Open a STEP pull request &nbsp; 3 · Review the report
        </p>
        <details className="mt-7 border-y border-line">
          <summary className="cursor-pointer py-4 text-sm font-medium text-white marker:text-muted">
            Show the setup file
          </summary>
          <div className="border-t border-line">
            <div className="flex items-center justify-between px-4 py-3">
              <span className="font-mono text-xs text-muted">.github/workflows/cad-review.yml</span>
              <button type="button" className="btn btn-secondary min-h-8 px-3 text-xs" onClick={copy}>
                {copyStatus || "Copy"}
              </button>
              <span className="sr-only" role="status" aria-live="polite">{copyStatus}</span>
            </div>
            <pre className="overflow-x-auto border-t border-line px-4 py-4 text-xs leading-6 text-white sm:text-sm"><code>{workflow}</code></pre>
          </div>
        </details>
      </div>
    </section>
  );
}
