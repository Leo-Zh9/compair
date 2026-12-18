"use client";

import { useState } from "react";

const workflow = `name: CAD review
on:
  pull_request:
    paths:
      - "**/*.[sS][tT][eE][pP]"
      - "**/*.[sS][tT][pP]"
      - "**/*.[sS][tT][lL]"
      - "**/*.[oO][bB][jJ]"
      - "**/*.3[mM][fF]"
      - "**/*.[iI][gG][sS]"
      - "**/*.[iI][gG][eE][sS]"
      - "**/*.[bB][rR][eE][pP]"
      - "**/*.[gG][lL][bB]"
      - "**/*.[gG][lL][tT][fF]"
      - "**/*.[dD][aA][eE]"
      - "**/*.[uU][rR][dD][fF]"
      - "**/*.[xX][aA][cC][rR][oO]"
      - "**/*.[dD][xX][fF]"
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
      - uses: Leo-Zh9/datum@a4b28f7317d24beb375d97b3198aa1ef231a2def
      - name: Link the 3D viewer
        if: always()
        env:
          PR: \${{ github.event.pull_request.html_url }}
        run: |
          echo "[Compare local files](https://datum-diff.vercel.app/compare/?files=1#source=$PR)" >> "$GITHUB_STEP_SUMMARY"`;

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
    <section id="github-action">
      <h2>Review CAD in GitHub</h2>
      <p>
        Add this workflow to your default branch. Datum reports changes on pull requests and links back to the viewer.
      </p>
      <div className="workflow-path">.github/workflows/cad-review.yml</div>
      <div className="workflow-actions">
        <button type="button" className="btn btn-primary" onClick={copy} aria-live="polite">
          {copyStatus || "Copy workflow"}
        </button>
        <a
          className="btn btn-secondary"
          download="cad-review.yml"
          href={"data:text/yaml;charset=utf-8," + encodeURIComponent(workflow + "\n")}
        >
          Download YAML ↓
        </a>
      </div>
      <details>
        <summary>View workflow</summary>
        <pre tabIndex={0}>
          <code>{workflow}</code>
        </pre>
      </details>
      <p className="workflow-note">
        The check runs on GitHub. Forks get a job summary. For 3D review, open both revisions on your device.
      </p>
    </section>
  );
}
