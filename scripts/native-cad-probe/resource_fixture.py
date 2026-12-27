"""Original deterministic large STEP fixture for browser resource diagnostics."""
import argparse
from pathlib import Path
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from oracle import compound, write


def generate(output, parts):
    # Distinct definitions prevent a single shared prototype from collapsing
    # the memory exercise. Spaced parts preserve unambiguous occurrence bounds.
    shapes = [
        BRepPrimAPI_MakeCylinder(
            gp_Ax2(gp_Pnt((i % 32) * 150., (i // 32) * 150., 0.), gp_Dir(0, 0, 1)),
            40. + i * .01, 10. + i * .005,
        ).Shape()
        for i in range(parts)
    ]
    write(compound(*shapes), output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--parts", type=int, default=512)
    args = parser.parse_args()
    if not 1 <= args.parts <= 1024:
        parser.error("parts must be in [1, 1024]")
    generate(args.output, args.parts)
