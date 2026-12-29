"use client";

import { useEffect, useState } from "react";
import { seen } from "@/lib/analytics";
import { DOCS_URL, SOURCE_URL } from "@/lib/site";
import { glideHeight } from "./glideHeight";

function makeWorkflow(detail: string) {
  return `name: CAD review
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
    paths:
      - ".github/workflows/cad-review.yml"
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
concurrency:
  group: cad-review-\${{ github.event.pull_request.number }}
  cancel-in-progress: true
permissions:
  contents: read${detail === "quiet" ? "" : "\n  pull-requests: write"}
jobs:
  cad-review:
    if: github.event.pull_request.draft == false
    timeout-minutes: 60
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
          lfs: true
      - uses: Leo-Zh9/compair@df16adc01e33730bd419d502a733b315ebdedb89
        with:
          time-limit: 3300
          ${detail === "quiet" ? 'comment: "false"' : "comment-detail: " + detail}
      - name: Link the 3D viewer
        if: always()
        env:
          PR: \${{ github.event.pull_request.html_url }}
        run: |
          echo "[Compare local files](https://compair-cad.vercel.app/studio/?files=1#source=$PR)" >> "$GITHUB_STEP_SUMMARY"`;
}

function Integration() {
  const [detail, setDetail] = useState("standard");
  const workflow = makeWorkflow(detail);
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
        Add this workflow file in a pull request, at the path below. {detail === "quiet" ? "The first report appears in the Actions tab." : "The first comment appears there."}
      </p>
      <label className="workflow-detail">
        PR comment
        <select
          value={detail}
          onChange={(event) => {
            setDetail(event.target.value);
            setCopyStatus("");
          }}
        >
          <option value="quiet">Off · report only</option>
          <option value="brief">Brief · counts</option>
          <option value="standard">Standard · highlights</option>
          <option value="full">Full · all files</option>
        </select>
      </label>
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
          Download file ↓
        </a>
      </div>
      <details>
        <summary>View workflow</summary>
        <pre tabIndex={0}>
          <code>{workflow}</code>
        </pre>
      </details>
      <p className="workflow-note">
        {detail === "quiet"
          ? "Read-only access. The report is in the Actions tab, and private repositories work too."
          : "One comment per pull request. It needs write access to pull requests and uses it only for this comment. Pull requests from forks get the report in the Actions tab. Private repositories work too, without the link to the 3D view. For that, compare the files on this site."}{" "}
        In a private repository, runs use your Actions minutes. Read the <a className="link" href={DOCS_URL + "github-review.md"} target="_blank" rel="noopener noreferrer">guide</a>{" "}
        or the <a className="link" href={SOURCE_URL} target="_blank" rel="noopener noreferrer">source</a>.
      </p>
    </section>
  );
}

type Setup = React.RefObject<HTMLDialogElement | null>;

// While the window is open, ?setup is in the address. A link or a reload opens it again and Back closes it.
export const setupInAddress = () => new URLSearchParams(location.search).has("setup");

export function openSetup(setup: Setup) {
  if (!setup.current?.open) setup.current?.showModal();
  if (!setupInAddress()) {
    const url = new URL(location.href);
    url.searchParams.set("setup", "1");
    history.pushState({ ...history.state, setup: true }, "", url);
  }
  seen("/setup");
}

export function dropSetup() {
  const url = new URL(location.href);
  url.searchParams.delete("setup");
  history.replaceState(history.state, "", url);
}

function leaveSetup() {
  if (!setupInAddress()) return;
  if (history.state?.setup) history.back();
  else dropSetup(); // a link with ?setup opened the page, so there is nothing to go back to
}

export function SetupDialog({ setup }: { setup: Setup }) {
  useEffect(() => glideHeight(setup.current!), [setup]);
  useEffect(() => {
    const follow = () => setupInAddress() ? openSetup(setup) : setup.current?.close();
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, [setup]);
  return (
    <dialog
      ref={setup}
      className="setup"
      aria-label="GitHub setup"
      onClose={leaveSetup}
      onClick={(e) => {
        // The second click of a double click on the button that opened the window lands beside it.
        if (e.target === e.currentTarget && e.detail < 2) setup.current?.close();
      }}
    >
      <div className="dialog-inner">
        <button className="close" aria-label="Close" onClick={() => setup.current?.close()}>
          ×
        </button>
        <Integration />
      </div>
    </dialog>
  );
}
