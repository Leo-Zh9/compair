"""Generate original regression solids. Tested with OCP 7.8.1.1.

Native read-back extents, not imported triangle extents, are the oracle.
"""
from pathlib import Path
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeBox
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepTools import BRepTools
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRep import BRep_Builder
from OCP.gp import gp_Trsf, gp_Ax1, gp_Pnt, gp_Dir
from OCP.TopLoc import TopLoc_Location
from OCP.STEPControl import STEPControl_Writer, STEPControl_Reader, STEPControl_AsIs
from OCP.IGESControl import IGESControl_Writer, IGESControl_Reader
from OCP.Bnd import Bnd_Box
from OCP.BRepBndLib import BRepBndLib
from OCP.TopoDS import TopoDS_Shape
from OCP.TopAbs import TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer

ROOT = Path(__file__).parent
t = gp_Trsf()
t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 0.02)
base = BRepPrimAPI_MakeCylinder(160, 10).Shape().Moved(TopLoc_Location(t))
cutter = BRepPrimAPI_MakeBox(gp_Pnt(159.84, -161, -1), gp_Pnt(161, 161, 11)).Shape()
cut = BRepAlgoAPI_Cut(base, cutter)
assert cut.IsDone()
for name, shape in [('base', base), ('head', cut.Shape())]:
    assert BRepCheck_Analyzer(shape).IsValid()
    assert BRepTools.Write_s(shape, str(ROOT / (name + '.brep')))
    step = STEPControl_Writer()
    step.Transfer(shape, STEPControl_AsIs)
    assert step.Write(str(ROOT / (name + '.step'))).name == 'IFSelect_RetDone'
    iges = IGESControl_Writer('MM', 1)
    assert iges.AddShape(shape)
    iges.ComputeModel()
    assert iges.Write(str(ROOT / (name + '.iges')))
    for ext, reader in [('brep', None), ('step', STEPControl_Reader), ('iges', IGESControl_Reader)]:
        path = str(ROOT / (name + '.' + ext))
        if reader:
            r = reader()
            assert r.ReadFile(path).name == 'IFSelect_RetDone'
            r.TransferRoots()
            readback = r.OneShape()
        else:
            readback = TopoDS_Shape()
            assert BRepTools.Read_s(readback, path, BRep_Builder())
        assert BRepCheck_Analyzer(readback).IsValid()
        solids = TopExp_Explorer(readback, TopAbs_SOLID)
        assert solids.More()
        solids.Next()
        assert not solids.More()
        box = Bnd_Box()
        BRepBndLib.AddOptimal_s(readback, box, False, False)
        assert abs(box.Get()[3] - (160 if name == 'base' else 159.84)) < 1e-6
        print(name, ext, box.Get())
