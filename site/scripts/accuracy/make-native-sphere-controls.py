"""Original analytic CAD regression controls using OCP 7.8.1.1."""
from pathlib import Path
from math import pi

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere
from OCP.BRepTools import BRepTools
from OCP.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf
from OCP.IGESControl import IGESControl_Writer
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer

out = Path(__file__).resolve().parents[3] / "fixtures" / "native-sphere"
out.mkdir(parents=True, exist_ok=True)

sphere = BRepPrimAPI_MakeSphere(5.0).Shape()
# A flat cap gives the otherwise symmetric sphere an observable orientation.
cap = BRepAlgoAPI_Cut(sphere, BRepPrimAPI_MakeBox(gp_Pnt(3, -6, -6), 4, 12, 12).Shape()).Shape()
cylinder = BRepPrimAPI_MakeCylinder(5.0, 8.0).Shape()
notch = BRepAlgoAPI_Cut(cylinder, BRepPrimAPI_MakeBox(gp_Pnt(3, -1, 2), 4, 2, 4).Shape()).Shape()
rotation = gp_Trsf()
rotation.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), pi / 2)

shapes = {
    "sphere-translated": BRepPrimAPI_MakeSphere(gp_Pnt(1, 0, 0), 5.0).Shape(),
    "sphere-cap": cap,
    "sphere-cap-rotated": BRepBuilderAPI_Transform(cap, rotation, True).Shape(),
    "cylinder-notched": notch,
    "cylinder-notched-rotated": BRepBuilderAPI_Transform(notch, rotation, True).Shape(),
}
for name, shape in shapes.items():
    step = STEPControl_Writer()
    step.Transfer(shape, STEPControl_AsIs)
    step.Write(str(out / (name + ".step")))
    iges = IGESControl_Writer("MM", 1)
    iges.AddShape(shape)
    iges.Write(str(out / (name + ".iges")))
    BRepTools.Write_s(shape, str(out / (name + ".brep")))
