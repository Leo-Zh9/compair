// Facts that appear in more than one place, kept here so they change in one place.

export const SITE_URL = "https://datum-diff.vercel.app/";
export const REPO_URL = "https://github.com/Leo-Zh9/datum";
export const DEFAULT_SAMPLE = "stealthburner-cw2";

// Voron-Tap#86 has no maintainer reply yet: this says what datum's report points to,
// nothing more. Update it here if the maintainers answer.
export const TAP_FINDING = {
  title: "An open question in Voron-Tap",
  issueLabel: "Voron-Tap#86",
  text:
    "Going back through Voron-Tap's history, datum's report points to the counterbore slope cutting into the screw head: " +
    "about 5.2 mm³ per diagonal screw, in every revision since r1. The issue had no answer, so I posted the numbers, " +
    "section images and steps to check it in FreeCAD.",
  url: "https://github.com/VoronDesign/Voron-Tap/issues/86#issuecomment-7757268517",
  linkText: "Read the comment on Voron-Tap#86",
  evidenceUrl: "https://github.com/Leo-Zh9/datum/blob/main/results/real/evidence/voron-tap-86/README.md",
};

export const CLI_EXAMPLES = `datum diff old.step new.step                       # Markdown report
datum diff -format json old.step new.step          # or csv
datum diff -fail-on geometry_modified,removed a.step b.step   # exit 1 for CI
datum git v1.0 HEAD CAD/frame.step                 # one file between two commits
datum git a6b4cb6 6c07fca CAD/VORON_Tap_r1.step CAD/VORON_Tap_r2.step   # renamed file`;

export const ACTION_EXAMPLE = `on:
  pull_request:
    paths: ["**/*.step", "**/*.stp"]
permissions:
  contents: read
  pull-requests: write
jobs:
  cad-report:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
        with: { fetch-depth: 0 }
      - uses: Leo-Zh9/datum@main
        with:
          paths: "CAD/*.step"
          fail-on: ""            # e.g. "geometry_modified,removed" to fail the check`;
