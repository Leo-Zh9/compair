"""Generate a small, original native CAD cohort, verify source read-back bounds.

Run using the project's pinned geometry-worker Python. No external CAD files
are needed. The prescribed coordinate extrema come from construction geometry;
OCCT read-back confirms that the export actually preserved those extrema.
"""
import argparse
import json
import math
from pathlib import Path
import statistics
import time

import OCP
from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Builder, BRep_Tool
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.BRepTools import BRepTools
from OCP.gp import gp_Ax1, gp_Dir, gp_Pln, gp_Pnt, gp_Trsf, gp_Vec
from OCP.IGESControl import IGESControl_Reader, IGESControl_Writer
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Reader, STEPControl_Writer
from OCP.TopAbs import TopAbs_SOLID, TopAbs_FACE, TopAbs_EDGE, TopAbs_VERTEX
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS_Compound, TopoDS_Shape

EPS = 1e-5
KINDS = (TopAbs_FACE, TopAbs_EDGE, TopAbs_VERTEX)

def read(path):
    if path.suffix == ".brep":
        shape = TopoDS_Shape()
        if not BRepTools.Read_s(shape, str(path), BRep_Builder()):
            raise ValueError(f"BRep read failed: {path}")
        return shape
    reader = STEPControl_Reader() if path.suffix == ".step" else IGESControl_Reader()
    if reader.ReadFile(str(path)).name != "IFSelect_RetDone":
        raise ValueError(f"CAD read failed: {path}")
    reader.TransferRoots()
    return reader.OneShape()

def write(shape, path):
    if path.suffix == ".brep":
        assert BRepTools.Write_s(shape, str(path))
    elif path.suffix == ".step":
        writer = STEPControl_Writer()
        writer.Transfer(shape, STEPControl_AsIs)
        assert writer.Write(str(path)).name == "IFSelect_RetDone"
    else:
        writer = IGESControl_Writer("MM", 1)
        assert writer.AddShape(shape)
        writer.ComputeModel()
        assert writer.Write(str(path))

def solids(shape):
    ex = TopExp_Explorer(shape, TopAbs_SOLID)
    while ex.More():
        yield ex.Current()
        ex.Next()

def source_measure(shape):
    # Same numerical operation as the probe, compiled natively in the pinned
    # worker. No render triangles participate. Timings exclude source import.
    def bounds():
        box = Bnd_Box()
        BRepBndLib.AddOptimal_s(shape, box, False, False)
        assert not box.IsVoid() and not box.IsOpen()
        lo, hi = box.CornerMin(), box.CornerMax()
        return [lo.X(), lo.Y(), lo.Z(), hi.X(), hi.Y(), hi.Z()]

    samples = []
    for _ in range(5):
        t = time.perf_counter()
        values = bounds()
        samples.append((time.perf_counter() - t) * 1000)

    t = time.perf_counter()
    valid = BRepCheck_Analyzer(shape).IsValid()
    check_ms = (time.perf_counter() - t) * 1000
    t = time.perf_counter()
    tolerances = [BRep_Tool.MaxTolerance_s(shape, kind) for kind in KINDS]
    assert all(math.isfinite(v) and v >= 0 for v in tolerances)
    tol_ms = (time.perf_counter() - t) * 1000

    return {"bounds": values, "maxEntityTolerance": max(tolerances),
            "valid": valid, "nominalBoundsMsMedian": statistics.median(samples),
            "validityMs": check_ms, "tolerancesMs": tol_ms}

def translation(shape, x, y, z):
    t = gp_Trsf()
    t.SetTranslation(gp_Vec(x, y, z))
    return shape.Moved(TopLoc_Location(t))

def rotation(shape, angle):
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), angle)
    return shape.Moved(TopLoc_Location(t))

def compound(*shapes):
    builder = BRep_Builder()
    result = TopoDS_Compound()
    builder.MakeCompound(result)
    for shape in shapes:
        builder.Add(result, shape)
    return result

def generate(out):
    out.mkdir(parents=True, exist_ok=True)
    base = rotation(BRepPrimAPI_MakeCylinder(160, 10).Shape(), 0.02)
    all_formats = ("brep", "step", "iges")
    cases = [("cylinder", base, [[-160, -160, 0, 160, 160, 10]], all_formats)]
    for depth in (0.14, 0.16, 0.18):
        cutter = BRepPrimAPI_MakeBox(gp_Pnt(160-depth, -161, -1), gp_Pnt(161, 161, 11)).Shape()
        op = BRepAlgoAPI_Cut(base, cutter)
        assert op.IsDone()
        cases.append((f"clip-{depth:.2f}", op.Shape(), [[-160, -160, 0, 160-depth, 160, 10]], all_formats))
    cases += [
        ("cylinder-translation", translation(base, 7.25, -4, 2), [[-152.75, -164, 2, 167.25, 156, 12]], all_formats),
        ("cylinder-rotation", rotation(base, 0.2), [[-160, -160, 0, 160, 160, 10]], all_formats),
    ]
    box = BRepPrimAPI_MakeBox(20, 10, 5).Shape()
    cases += [
        ("box", box, [[0, 0, 0, 20, 10, 5]], all_formats),
        ("box-rotation", rotation(box, math.pi/2), [[-10, 0, 0, 0, 20, 5]], all_formats),
        ("two-solids", compound(translation(box, -20, 0, 0), translation(box, 40, 1, 2)),
         [[-20, 0, 0, 0, 10, 5], [40, 1, 2, 60, 11, 7]], ("brep", "step")),
        ("open-face", BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(0,0,0),gp_Dir(0,0,1)), 0, 10, 0, 5).Face(),
         [], ("brep",)),
    ]
    rows = []
    for name, shape, prescribed, formats in cases:
        for ext in formats:
            path = out / (name + "." + ext)
            write(shape, path)
            t = time.perf_counter()
            native = read(path)
            parse_ms = (time.perf_counter() - t) * 1000
            measured = sorted((source_measure(s) for s in solids(native)), key=lambda m: m["bounds"][0])
            assert len(measured) == len(prescribed), (path.name, measured)
            for actual, expected in zip(measured, prescribed):
                assert actual["valid"], path.name
                assert max(abs(a-b) for a,b in zip(actual["bounds"], expected)) < EPS, (path.name, actual, expected)
            rows.append({"file": path.name, "expectedBounds": prescribed, "native": measured, "parseMs": parse_ms})
            print(path.name, "verified", [r["bounds"] for r in measured], flush=True)
    manifest = {"schema": 1, "oracle": OCP.__version__, "epsilon": EPS, "cases": rows}
    (out / "oracle.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"{len(rows)} native source read-back cases verified")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    generate(args.out)
