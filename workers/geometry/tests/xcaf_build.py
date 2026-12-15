"""Builds small STEP assemblies with XCAF directly, for importer tests."""

from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Trsf, gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPCAFControl import STEPCAFControl_Writer
from OCP.STEPControl import STEPControl_AsIs
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDocStd import TDocStd_Document
from OCP.TopLoc import TopLoc_Location
from OCP.XCAFApp import XCAFApp_Application
from OCP.XCAFDoc import XCAFDoc_DocumentTool


def at(x, y, z):
    t = gp_Trsf()
    t.SetTranslation(gp_Vec(x, y, z))
    return TopLoc_Location(t)


def bracket_assembly(path, bolt_count=4):
    """plate + bolts (one definition, many instances) inside a sub-assembly used twice."""
    app = XCAFApp_Application.GetApplication_s()
    doc = TDocStd_Document(TCollection_ExtendedString("XmlXCAF"))
    app.InitDocument(doc)
    st = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    plate = st.AddShape(BRepPrimAPI_MakeBox(40, 40, 5).Shape(), False)
    TDataStd_Name.Set_s(plate, TCollection_ExtendedString("plate"))
    bolt = st.AddShape(BRepPrimAPI_MakeCylinder(2, 12).Shape(), False)
    TDataStd_Name.Set_s(bolt, TCollection_ExtendedString("M4 bolt"))
    sub = st.NewShape()
    TDataStd_Name.Set_s(sub, TCollection_ExtendedString("bracket"))
    st.AddComponent(sub, plate, at(0, 0, 0))
    for i in range(bolt_count):
        st.AddComponent(sub, bolt, at(5 + 30 * (i % 2), 5 + 30 * (i // 2 % 2), -3))
    top = st.NewShape()
    TDataStd_Name.Set_s(top, TCollection_ExtendedString("frame"))
    st.AddComponent(top, sub, at(0, 0, 0))
    st.AddComponent(top, sub, at(100, 0, 0))
    st.UpdateAssemblies()
    w = STEPCAFControl_Writer()
    w.Transfer(doc, STEPControl_AsIs)
    assert w.Write(path) == IFSelect_RetDone
