# Local STEP comparison

The `compair` command compares two STEP files with the same exact geometry checks as the GitHub Action. It reads only STEP. The [format guide](../formats.md) has the other types.

## Install

You need Git, Bash, Python 3.12 and the Go version in [go.mod](../../services/api/go.mod). It is tested on Linux x86-64 only. Clone the repository outside your own project.

```sh
git clone https://github.com/Leo-Zh9/compair.git
cd compair
mkdir -p "$HOME/.local/opt"
bash docs/integrations/install-step-cli.sh "$HOME/.local/opt/compair"
export PATH="$HOME/.local/opt/compair/bin:$PATH"
```

The script builds the command from the checkout and downloads its dependencies. It does not change your shell configuration. Your files stay on your computer.

The install folder must not exist yet, and it cannot be moved later. To change versions, install into another new folder. `source-revision.txt`, `worker-version.json` and `python-versions.txt` in it say what was installed. When an install stops halfway, its folder stays and has no `compair` command.

The command keeps computed geometry in the cache folder of your system, or in `COMPAIR_CACHE`. It can hold part names and dimensions, so use a private folder for confidential files.

After `diff`, `git`, `reprint` or `analyze`, it sends the word `command-line` to [the usage counter](../../site/README.md#comparisons) of Compair, and nothing about you or your files. It waits one second at most. `DO_NOT_TRACK=1` turns this off.

To build it by hand, see the [development guide](../development.md#exact-step-tools).

## Verify the installation

From the Compair checkout, run:

```sh
COMPAIR="$(command -v compair)" bash docs/integrations/verify-step-cli.sh
```

This compares two versions of a gantry from this repository. Its linear rail grew from 360 to 380 mm. The last line says `STEP smoke check passed: changed, policy gate, identical.`

## Compare revisions

```sh
compair diff -time-limit 90s -format json old.step new.step > report.json
compair diff -time-limit 90s -json-output report.json old.step new.step
```

The second command writes Markdown to the terminal and JSON to the file. `-format` takes `md` (the default), `json` or `csv`. Use a new file for each run, so that the report of an earlier run is not taken for a new one. When a file is damaged, standard output has a sentence about it instead of a report.

To compare two commits, run this in your own repository:

```sh
compair git -time-limit 90s -format json BASE HEAD CAD/frame.step
compair git -time-limit 90s -format json BASE HEAD CAD/old.step CAD/new.step
```

Replace BASE and HEAD with the commits. The second form is for a renamed file. Put options before the file names. `compair git` can download missing Git LFS files from the remote of the repository.

## Read the result

| Exit status | Meaning |
| --- | --- |
| 0 | Completed. There can still be changes or inconclusive checks. |
| 1 | A category named in `-fail-on` was found. The report is written. |
| 2 | Usage or another error |
| 66 | A damaged STEP file |
| 124 | Time ran out while reading the files. When it runs out later, the remaining checks are inconclusive in the report. |

Without `-fail-on`, changes do not cause exit 1. The command does not reject a misspelled category, and it then never matches. For example:

```sh
compair diff -time-limit 90s -format json -fail-on geometry_modified,removed old.step new.step
```

Read `counts`, `changes`, `matches`, `remarks` and `undrawn`. [AGENTS.md](../../AGENTS.md#read-a-report) explains them. An empty list of changes does not prove that both files have the same shape. An uncertain match, an unfinished check and `geometry_inconclusive` are not confirmed edits. A missing measurement is not a zero. The JSON of this command has no version number, so keep to one commit of Compair when a program reads it.

Reports can contain part names, coordinates and dimensions, so check them before you share them.

For pull requests with several files, see the [GitHub review guide](../github-review.md). For coding agents, see [AGENTS.md](../../AGENTS.md).
