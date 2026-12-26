"""Generate original analytical spherical-cut controls using OCP 7.8.1.1."""
from pathlib import Path
from math import asin, pi

from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeSphere
from OCP.gp import gp_Pnt
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer

out = Path(__file__).resolve().parents[3] / "fixtures" / "step-spherical-trim"
out.mkdir(parents=True, exist_ok=True)
sphere = BRepPrimAPI_MakeSphere(5.0).Shape()
right = BRepPrimAPI_MakeBox(gp_Pnt(3, -6, -6), 4, 12, 12).Shape()
left = BRepPrimAPI_MakeBox(gp_Pnt(-7, -6, -6), 4, 12, 12).Shape()
shapes = {
    "right-minor": BRepAlgoAPI_Common(sphere, right).Shape(),
    "left-minor": BRepAlgoAPI_Common(sphere, left).Shape(),
    "right-major": BRepAlgoAPI_Cut(sphere, left).Shape(),
    "native-polar-minor": BRepPrimAPI_MakeSphere(5.0, asin(3 / 5), pi / 2).Shape(),
    "native-polar-major": BRepPrimAPI_MakeSphere(5.0, -pi / 2, asin(3 / 5)).Shape(),
}
for name, shape in shapes.items():
    step = STEPControl_Writer()
    step.Transfer(shape, STEPControl_AsIs)
    step.Write(str(out / (name + ".step")))
