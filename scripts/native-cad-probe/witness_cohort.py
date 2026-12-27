"""Generate and measure same-frame native CAD edits; use the pinned OCP worker.

Optional --pump-dir points to the prior externally sourced Pump_TopCover
clip cohort (#342/#357); no downloads or external files are needed otherwise.
"""
import argparse
import json
import math
from pathlib import Path
import subprocess
import sys

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Pnt

import oracle


def generate_diagonal(out):
    base = oracle.rotation(BRepPrimAPI_MakeCylinder(160, 10).Shape(), .02 + math.pi / 4)
    for ext in ("brep", "step", "iges"):
        oracle.write(base, out / f"diagonal-base.{ext}")
        for depth in (.14, .16, .18):
            cutter = oracle.rotation(
                BRepPrimAPI_MakeBox(gp_Pnt(160-depth, -161, -1), gp_Pnt(161, 161, 11)).Shape(),
                math.pi / 4,
            )
            op = BRepAlgoAPI_Cut(base, cutter)
            assert op.IsDone()
            path = out / f"diagonal-{depth:.2f}.{ext}"
            oracle.write(op.Shape(), path)
            orig = oracle.source_measure(oracle.read(out / f"diagonal-base.{ext}"))
            edit = oracle.source_measure(oracle.read(path))
            assert orig["valid"] and edit["valid"]
            assert max(abs(a-b) for a, b in zip(orig["bounds"], edit["bounds"])) < oracle.EPS


def main(out, pump_dir):
    out.mkdir(parents=True, exist_ok=True)
    fixtures = out / "fixtures"
    oracle.generate(fixtures)
    generate_diagonal(fixtures)
    cases = []
    for ext in ("brep", "step", "iges"):
        for depth in (0, .14, .16, .18):
            base = fixtures / f"cylinder.{ext}"
            edit = fixtures / f"clip-{depth:.2f}.{ext}" if depth else base
            cases.append((f"cylinder-{ext}-{depth}", depth, ["--files", str(base), str(edit)]))
        for depth in (.14, .16, .18):
            base = fixtures / f"diagonal-base.{ext}"
            edit = fixtures / f"diagonal-{depth:.2f}.{ext}"
            cases.append((f"diagonal-{ext}-{depth}", depth, ["--files", str(base), str(edit)]))
    cases.extend((f"blind-bore-{depth}", depth, ["--bore", str(depth)]) for depth in (0, .14, .16, .18, .5))
    if pump_dir:
        for depth in (.1, .16, .18, .5):
            args = ["--files", str(pump_dir / "Pump_TopCover-base.brep"),
                    str(pump_dir / f"Pump_TopCover-clip-{depth}.brep")]
            cases.append((f"pump-{depth}", depth, args))
    rows = []
    for name, depth, args in cases:
        row = {"case": name, "prescribed_mm": depth}
        try:
            p = subprocess.run([sys.executable, str(Path(__file__).with_name("local_witness.py")), *args],
                               capture_output=True, text=True, timeout=24)
            payloads = [line for line in p.stdout.splitlines() if line.startswith("{")]
            if p.returncode or not payloads:
                row["error"] = p.stderr[-500:] or "No JSON result"
            else:
                row.update(json.loads(payloads[-1]))
        except subprocess.TimeoutExpired:
            row["error"] = "24s hard process timeout"
        rows.append(row)
        (out / "results.json").write_text(json.dumps(rows, indent=2) + "\n")
        print(row, flush=True)
    positives = [r for r in rows if r["prescribed_mm"] > .15]
    controls = [r for r in rows if r["prescribed_mm"] <= .15]
    assert not any("error" in r for r in rows)
    assert all(r["centerWitness"] and abs(r["centerWitness"]["distance"] - r["prescribed_mm"]) < 1e-5
               for r in positives)
    assert all(r["centerWitness"] is None for r in controls)
    print(f"Positive numerical candidates: existing {sum(r['witness'] for r in positives)}/{len(positives)}, "
          f"projected face-centre {len(positives)}/{len(positives)}; {len(controls)} controls had no candidate")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("--pump-dir", type=Path)
    args = parser.parse_args()
    main(args.out, args.pump_dir)
