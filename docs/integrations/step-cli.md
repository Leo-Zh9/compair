# Local STEP comparison

The command-line program is called `compair`. It compares two STEP revisions using the same exact geometry path as the GitHub Action. The browser and the Action cover additional formats; their sampled shape results have different limits. See [formats](../formats.md).

## Install into a separate directory

From a trusted Compair checkout, the helper builds the same native CLI and installs the locked Python runtime packages used by the GitHub Action. It requires Git, Bash, Python 3.12 and the Go version in [go.mod](../../services/api/go.mod), but does not install Node or FreeCAD. It builds the committed native sources in a separate directory, ignoring local Go workspaces and build flags, and does not edit your shell configuration. Linux x86-64 has been tested; other platforms are not verified by this helper.

```sh
mkdir -p "$HOME/.local/opt"
bash docs/integrations/install-step-cli.sh "$HOME/.local/opt/compair"
export PATH="$HOME/.local/opt/compair/bin:$PATH"
```

The installed launcher uses its own geometry worker, so you can run `compair` in another repository without setting `COMPAIR_GEOM`. Keep the installation in its original location (Python virtual environments are not relocatable). `source-revision.txt`, `worker-version.json` and `python-versions.txt` record its source and runtime versions; this is a source installation, not a bit-reproducible binary distribution. Install into a different new directory to switch versions. An incomplete install is left for inspection, without an executable launcher.

The install downloads dependencies, including native geometry wheels. It does not publish files or require a Compair account. A private `COMPAIR_CACHE` can be set as described below.

## Install from source

In a Linux or macOS shell with Git, Go (the version in [go.mod](../../services/api/go.mod)) and Python 3.12 installed, choose a checkout you trust. The commands below use the worker's locked runtime dependencies, as the Action does. A standalone CLI comparison does not require the site, Node or FreeCAD.

```sh
git clone https://github.com/Leo-Zh9/compair.git
cd compair
python3.12 -m venv workers/geometry/.venv
workers/geometry/.venv/bin/python -m pip install --no-deps -r workers/geometry/requirements.lock
workers/geometry/.venv/bin/python -m pip install --no-deps ./workers/geometry
workers/geometry/.venv/bin/python -m pip check
(cd services/api && go build -o bin/compair ./cmd/compair)
```

Keep this tool checkout separate from the project being reviewed. The Python source build may generate local build metadata; do not commit that metadata as a project change.

Native geometry wheels must be available for your Python version and platform. These commands have been exercised on Linux x86-64; macOS and Windows are not verified here.

Use absolute executable paths before changing to another repository:

```sh
export PATH="$PWD/services/api/bin:$PATH"
export COMPAIR_GEOM="$PWD/workers/geometry/.venv/bin/compair-geom"
```

The tool caches geometry locally (under the OS user cache directory unless `COMPAIR_CACHE` is set). Use a private cache directory if the inputs are confidential. Installation downloads dependencies; local file comparison does not require a Compair account or upload.

After `diff`, `git`, `reprint` or `analyze`, the tool sends the word `command-line` to [the usage counter](../../site/README.md#comparisons) of Compair, and nothing about you or your files. It waits one second at most. Set `DO_NOT_TRACK=1` to turn this off.

## Verify the installation

From the Compair checkout, run:

```sh
COMPAIR="$(command -v compair)" bash docs/integrations/verify-step-cli.sh
```

For the manual source build, omit `COMPAIR` to use the binary in the checkout.

This compares a committed controlled gantry fixture whose linear rail grew from 360 to 380 mm. It checks that JSON reports a geometry change, that the same change trips an explicit policy gate, and that comparing the identical input does not trip that gate. No external CAD downloads or regeneration are needed.

## Compare revisions

```sh
compair diff -time-limit 90s -format json old.step new.step > report.json
compair diff -time-limit 90s -json-output report.json old.step new.step
```

The second command writes Markdown to the terminal and JSON to the specified path. Use a new report path per run so a failed command cannot leave an older result mistaken for a new one. A damaged file can produce a diagnostic on stdout, so validate JSON before consumption.

To compare revisions in your own Git repository, first ensure both commits are available and any required LFS objects are accessible. Run from that repository, not the Compair checkout:

```sh
compair git -time-limit 90s -format json BASE HEAD CAD/frame.step
compair git -time-limit 90s -format json BASE HEAD CAD/old.step CAD/new.step
```

Replace BASE and HEAD with the intended revisions. The second form supplies an old and new path for a rename. Put options before the positional arguments. Git comparisons may download missing Git LFS objects from the repository’s remote; for strictly offline comparisons use materialized local STEP files and set `DO_NOT_TRACK=1`.

## Read the result

| Exit status | Meaning |
| --- | --- |
| 0 | The command completed; a selected policy category did not trigger. Changes or inconclusive checks can still be present. |
| 1 | A category explicitly named in `-fail-on` occurred; a report is written before this exit. |
| 2 | Usage or another comparison error. |
| 66 | Damaged STEP input. |
| 124 | Time ran out before both files could be read. Checks that time out after successful extraction can instead appear as inconclusive in a report. |

Without `-fail-on`, changes do not cause exit 1. Use exact category names: the CLI does not reject an unrecognized category, so a typo can leave a gate green. For example:

```sh
compair diff -time-limit 90s -format json -fail-on geometry_modified,removed old.step new.step
```

Read `counts`, `changes` (including the category, before/after values and evidence available for each finding), `matches`, and any `remarks` or `undrawn` entries. An empty change list alone is not a certificate that all geometry is equivalent. Keep uncertain matches, incomplete checks and `geometry_inconclusive` distinct from confirmed edits. A missing measurement is not a zero. Treat output-write errors as failures and discard any partial report. A failed command may emit a diagnostic instead of a report on stdout. The current native JSON has no public schema version; pin the CLI and its geometry worker to a known checkout before integrating, and validate reports rather than assuming compatibility with browser reports.

For automated PR review across multiple files and formats, follow the [GitHub review guide](../github-review.md), including its per-file states, base/head semantics, permissions and time limits. Without a gate, even a failed file comparison may leave the Action green. Do not share reports or cache contents without reviewing them: they can contain proprietary part names, coordinates and dimensions.

Copy the [Compair skill directory](../../skills/compair) into your agent client's local skills directory if that client supports the Agent Skills format. The [skill](../../skills/compair/SKILL.md) describes how to invoke this same CLI and cite its evidence. Configure the CLI and worker on the agent's execution host first. Client-specific installation and discovery are not tested here; this is not an MCP server or a separate geometry engine.
