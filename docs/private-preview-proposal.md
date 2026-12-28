# Previewing more files, including private repositories

Design investigation for [#174](https://github.com/Leo-Zh9/compair/issues/174). No preview behavior or permissions change in this proposal.

## What works today

The Action's `preview_links` in `.github/actions/revision-report/render_comment.py` emits a link for up to three comparable pairs, at most 1,800 characters. It deliberately emits no private paths to the viewer. `site/src/lib/githubPreview.ts` checks paths and the two commit IDs, downloads only the selected pair without credentials or referrers, rejects redirects, caps each response at 100 MiB and times out after 45 seconds. Its PR lookup uses the compare API (at most 300 files). An added or removed file has no paired revision. The Action currently stores only the JSON report in a GitHub artifact (14-day retention); the site is a static export.

## Options

| | GitHub artifact with viewer and models | Authenticated viewer fetching directly from GitHub |
| --- | --- | --- |
| Reader | Sign in on GitHub and download; may need to serve the bundled viewer locally for workers or WASM | Sign in, select an authorized repository, then choose a file |
| Setup | Opt-in Action packaging; pin offline viewer, manifest and assets | Selected-repository GitHub App installation and authentication flow; organization approval may be needed |
| Large models | Download and storage grow with all archived revisions, even if only one is opened | Fetch one pair on demand; API, LFS and browser memory limits remain |
| Lifetime | Immutable run artifact; deletion and retention expiry break its link | Stable authenticated entry point can resolve a new PR head; pin exact reviewed revision separately |
| Cost | Private Actions minutes, artifact storage and transfer; more for bundled viewer/assets | GitHub API quota, authorization service operation and LFS transfer; no Compair model storage |

A plain HTML artifact is not established to execute safely on GitHub, nor is a ZIP containing a static app guaranteed to run on `file://`. Prefer a **data-only archive** imported explicitly into the local viewer as the first private experiment. GitHub authorizes the archive download; the user opens it locally. No public relay or signed redirect is passed through the viewer. Avoid executable HTML, JavaScript or arbitrary remote dependencies in the archive. A 10-pair PR with two 10 MB revisions per pair and three retained runs would consume roughly 600 MB before compression. Cap total bytes, per-file bytes, number of entries and retention. Keep packaging off by default.

GitHub's [artifact access](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts) uses repository read permission. [Artifact download API](https://docs.github.com/en/rest/actions/artifacts) redirects to a short-lived URL; that URL is a bearer capability, not a stable address. The [Contents API](https://docs.github.com/en/rest/repos/contents) has size limits even for authorized requests. The [PR files API](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files) paginates and has a maximum; it is not a substitute for the exact Action manifest, especially with an explicit comparison base. GitHub's [OAuth best practices](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/best-practices-for-creating-an-oauth-app) favor granular GitHub App permissions. A static site must not contain an OAuth secret or ask users for a broad PAT.

## Stable address and trust

A PR/comment permalink can lead to the latest immutable artifact, but its artifact URL cannot remain unchanged across revisions. That does not meet the literal stable viewer address requirement. If that is mandatory, a resolver must authenticate repository and run access before exposing the repository, path or revision metadata. Review whether an opaque stable identifier requires persistent lookup state, and whether an auth backend is acceptable even if it never receives CAD bytes. Never put a token, signed URL, private path or model in a viewer link. A copied address alone must not authorize access.

An artifact should contain only the exact files selected by a trusted Action run and a versioned manifest identifying the repo/run/commits, relative entry IDs, lengths, hashes, units, tolerance and omissions. Never package the whole checkout or execute code from a PR in a privileged workflow. Fork/read-only workflows must not gain write or artifact-reading credentials. Import using bounded streaming; reject traversal, symlinks, duplicate/aliased entries, oversized expansion and mismatched hashes. Do not auto-resolve external references from model files. Review only in a network-disabled viewer mode, including analytics, referrers and third-party scripts. Revocation prevents future downloads; it cannot recall a copy already downloaded. Make this limit explicit.

## Proposed order

1. Improve bounded public access first: preserve quick links, add links for eligible pairs and show explicit reasons for unsupported, missing, unpaired or oversized files. Keep exact revision pins. Do not imply every file is viewable when manifest or API limits truncate the list.
2. Prototype the opt-in GitHub-authorized data-only archive. No new source upload, token or OAuth backend. Pin and validate the manifest before opening a file.
3. Only if a stable one-click address remains required, investigate a read-only, selected-repository GitHub App. Test private LFS, revocation, expiry, SSO, redirects, logout and caching before deployment. Never forward credentials to a redirected host or store private source in a persistent browser cache.

## Acceptance gates

Use a synthetic PR with more than three pairs, renames, added/deleted files, failed analysis, long paths, unsupported formats and missing/oversize LFS objects. Ensure preview availability agrees with the manifest; preserve exact versus sampled coverage and stale-head warnings.

For a future private test, use an approved disposable repository. Verify access with a reader and without, then revoke the reader. Test copied links, old and concurrent runs, expired artifacts, malformed archives and offline rendering. Inspect network traffic and logs for leaked metadata, tokens or CAD content; verify nothing reaches Compair or analytics. Measure peak archive expansion, browser memory and storage before increasing limits.

No authenticated private artifact, live OAuth or private CAD access has been exercised here. Keep the privacy and stable-link gates open before production implementation.
