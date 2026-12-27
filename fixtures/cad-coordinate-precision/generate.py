from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.gp import gp_Pnt
from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs
from OCP.IGESControl import IGESControl_Writer
from OCP.BRepTools import BRepTools
from pathlib import Path
root=Path(__file__).parent
for offset in (0,1000000,-1000000):
 for tag,edit,shift in [('base',0,0),('head',.02,0),('moved',0,.25)]:
  stem=root/f'{offset}-{tag}'
  box=BRepPrimAPI_MakeBox(gp_Pnt(offset+shift,0,0),10+edit,10,10).Shape()
  s=STEPControl_Writer();s.Transfer(box,STEPControl_AsIs);s.Write(str(stem)+'.step')
  i=IGESControl_Writer('MM',1);i.AddShape(box);i.Write(str(stem)+'.iges')
  BRepTools.Write_s(box,str(stem)+'.brep')
