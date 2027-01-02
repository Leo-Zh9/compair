---
name: compair
description: Compare two STEP files, or a STEP file at two Git commits, and interpret the Compair geometry report, or add the Compair GitHub Action, which reviews 3D models and drawings on pull requests, to a repository. Use for checking actual exported design changes, not for creating geometry or inferring changes from screenshots.
---

# Review design changes with Compair

## Add the pull request review to a repository

Follow [Add the GitHub Action](../../AGENTS.md#add-the-github-action), including how to check the first run. If your host loads a copy of this skill, read `https://raw.githubusercontent.com/Leo-Zh9/compair/main/AGENTS.md`. Take the workflow and its pinned commit from that file, not from memory. Do not push or open a pull request unless the user asked.

## Compare STEP files on this machine

Use the local `compair` CLI. Check that the executable and `compair-geom` worker are installed before starting, following [the local CLI guide](../../docs/integrations/step-cli.md) from the Compair checkout. If your host loads a copy of this skill, find that guide at `https://github.com/Leo-Zh9/compair/blob/main/docs/integrations/step-cli.md`.

1. Identify the two STEP files or the two Git commits and path(s) the user wants compared. Confirm which is older; use explicit paths or immutable commit IDs. Work in the intended Git repository for revision comparisons.
2. Use a private, writable output and cache directory. Do not send geometry or derived reports to a remote service by default. A local CLI report may contain part names and dimensions.
3. Run a bounded comparison:

   ```sh
   compair diff -time-limit 90s -format json /path/old.step /path/new.step
   compair git -time-limit 90s -format json BASE HEAD CAD/frame.step
   ```

   For a rename, pass the old and new paths after the two revisions. Replace all example arguments. Save stdout to a fresh file if a durable report is needed; check the exit status and parse the JSON before using it.

4. Report confirmed edit categories and affected parts using `counts` and `changes`; cite before/after values, fields and evidence when available. Inspect `matches` and warnings for uncertainty. Separate `geometry_inconclusive`, uncertain matches and incomplete checks from verified results. An empty report or exit 0 does not by itself prove unchanged geometry. Never fill in unavailable measurements.
5. A gate is opt-in: only supply `-fail-on` when the caller has specified a policy. Exit codes: 0 completed, 1 a selected category was found (with a report), 2 usage or another failure, 66 damaged file, 124 read timeout. If a command fails, explain the failure instead of inventing a result; never reuse stale JSON.

The CLI here is for STEP files. For other supported formats use `review.mjs` ([AGENTS.md](../../AGENTS.md#compare-other-files-locally)), the browser or the GitHub Action, with their documented limitations. Sampled shape comparisons may miss small edits. Do not claim exact results for a sampled comparison or say an unreviewed file passed. This skill does not upload, modify or approve designs. After a comparison the tools send the word `command-line` to Compair's usage counter, and nothing about the files; `DO_NOT_TRACK=1` turns it off.
