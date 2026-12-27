"""Read the pinned #347 source fixtures with the independent native kernel."""
import argparse
import json
from pathlib import Path
from oracle import read, solids, source_measure, EPS

EXPECTED = {
    "native-sphere/sphere-cap.step": [-5,-5,-5,3,5,5],
    "native-sphere/sphere-cap-rotated.step": [-5,-5,-5,5,3,5],
    "step-spherical-trim/left-minor.step": [-5,-4,-4,-3,4,4],
    "step-spherical-trim/right-minor.step": [3,-4,-4,5,4,4],
    "step-spherical-trim/native-polar-minor.step": [-4,-4,3,4,4,5],
    "step-spherical-trim/native-polar-major.step": [-5,-5,-5,5,5,3],
    "step-spherical-trim/right-major.step": [-5,-5,-5,5,5,5],
}

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixtures", type=Path)
    parser.add_argument("output", type=Path)
    a = parser.parse_args()
    cases = []
    for relative, expected in EXPECTED.items():
        shapes = list(solids(read(a.fixtures / relative)))
        assert len(shapes) == 1
        actual = source_measure(shapes[0])
        assert actual["valid"] and max(abs(v-w) for v,w in zip(actual["bounds"], expected)) < EPS
        cases.append({"file": relative, "expected": expected, "native": actual,
                      "knownWrongRender": relative.startswith("native-sphere/")})
    a.output.write_text(json.dumps({"epsilon": EPS, "cases":cases}, indent=2)+"\n")
    print(len(cases), "native spherical trim controls validated")
