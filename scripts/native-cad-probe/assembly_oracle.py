"""Validate native occurrence bounds in the repository's controlled STEP corpus.

The existing fixture truth describes the intentional geometry/assembly edits.
This oracle validates source read-back, not whether every intentional edit is
detected. Run in the pinned OCP worker environment.
"""
import argparse
import json
from pathlib import Path

from oracle import EPS, read, solids, source_measure


def generate(repo, output):
    fixtures = sorted((repo / "fixtures/controlled").glob("*/*.step"))
    if not fixtures:
        raise ValueError("No controlled STEP fixture files")
    cases = []
    for path in fixtures:
        measured = [source_measure(s) for s in solids(read(path))]
        if not measured or not all(m["valid"] for m in measured):
            raise ValueError(f"Expected valid solid occurrences: {path}")
        cases.append({"file": str(path.relative_to(repo)), "solids": measured})
        print(cases[-1]["file"], len(measured), flush=True)
    output.parent.mkdir(parents=True, exist_ok=True)
    manifest = {"schema": 1, "epsilon": EPS, "cases": cases}
    output.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"{len(cases)} files, {sum(len(c['solids']) for c in cases)} native solid occurrences")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    generate(args.repo.resolve(), args.output)
