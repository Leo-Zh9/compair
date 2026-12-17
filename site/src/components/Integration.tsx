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
      - uses: Leo-Zh9/datum@v0.4.0
      - name: Link the 3D viewer
        if: always()
        env:
          PR: \${{ github.event.pull_request.html_url }}
        run: |
          echo "[Compare local STEP files](https://datum-diff.vercel.app/compare/?files=1#source=$PR)" >> "$GITHUB_STEP_SUMMARY"`;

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
    <section id="github-action" className="w-full">
      <p className="text-xs font-medium tracking-[.18em] text-muted">GITHUB ACTION</p>
      <div className="mt-4 grid gap-6 lg:grid-cols-[.8fr_1.2fr] lg:gap-10">
        <div>
          <h1 className="max-w-[13ch] text-4xl font-medium leading-[.98] tracking-[-.065em] sm:text-6xl">
            Add one workflow. Review changes in the PR.
          </h1>
          <p className="mt-5 max-w-md text-sm leading-relaxed text-muted sm:text-base">
            Save this workflow in your repository. Datum posts a STEP change summary on same-repository pull requests.
            The job summary links to the local viewer and back to your PR.
          </p>
          <p className="mt-5 font-mono text-[11px] text-faint">
            The viewer needs both STEP files. They stay on your device.
          </p>
        </div>
        <div className="min-w-0 border-y border-line">
          <div className="flex items-center justify-between gap-3 py-3">
            <span className="wrap-anywhere font-mono text-xs text-muted">.github/workflows/cad-review.yml</span>
            <button type="button" className="btn btn-secondary min-h-8 px-3 text-xs" onClick={copy}>
              {copyStatus || "Copy"}
            </button>
            <span className="sr-only" role="status" aria-live="polite">
              {copyStatus}
            </span>
          </div>
          <pre className="max-h-[46svh] overflow-auto border-t border-line py-3 text-[11px] leading-5 text-white sm:text-xs sm:leading-6">
            <code>{workflow}</code>
          </pre>
        </div>
      </div>
    </section>
  );
}
