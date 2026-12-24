"""Assembly-aware STEP import through Open CASCADE XDE.

A definition is a reusable shape (a part or a sub-assembly). An instance is one
placement of a definition inside a parent assembly definition. A bolt used eight
times is one definition and eight instances.
"""

from __future__ import annotations

import hashlib
import io
import os
import re
from dataclasses import dataclass, field

from OCP.BinTools import BinTools, BinTools_FormatVersion
from OCP.IFSelect import IFSelect_RetDone
from OCP.Interface import Interface_Static
from OCP.Quantity import Quantity_Color
from OCP.StepBasic import StepBasic_UncertaintyMeasureWithUnit
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_Label
from OCP.TDocStd import TDocStd_Document
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS_Shape
from OCP.XCAFApp import XCAFApp_Application
from OCP.XCAFDoc import (
    XCAFDoc_ColorCurv,
    XCAFDoc_ColorGen,
    XCAFDoc_ColorSurf,
    XCAFDoc_ColorTool,
    XCAFDoc_DocumentTool,
    XCAFDoc_ShapeTool,
)
from OCP.collections import Sequence_TCollection_AsciiString, Sequence_TDF_Label

from . import limits
from .damaged import damage


FINE_NUMBER = re.compile(rb"CARTESIAN_POINT\s*\([^;]*?\.\d{7}")
UNIT_MM = {"millimetre": 1.0, "inch": 25.4}


class ImportError_(Exception):
    """Structured import failure. code is stable, message is for people."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class Definition:
    key: str
    name: str
    kind: str  # "part" or "assembly"
    source_id: str | None
    color: list[float] | None
    shape: TopoDS_Shape | None = field(repr=False, default=None)
    brep_sha256: str | None = None


@dataclass
class Instance:
    key: str
    parent: str
    child: str
    name: str
    source_id: str | None
    transform: list[float]  # row-major 4x4, translation in mm


@dataclass
class Extraction:
    file_sha256: str
    file_bytes: int
    file_units: list[str]
    roots: list[str]
    definitions: dict[str, Definition]
    instances: list[Instance]
    warnings: list[str]
    damaged: bool = False


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_step_file(path: str) -> tuple[bool, bool]:
    """Refuses what cannot be read. The first value is True when data is lost that no shape needs, such
    as a color, the second one when no point in the file has more than 6 decimals."""
    size = os.path.getsize(path)
    if size == 0:
        raise ImportError_("empty_file", "file is empty")
    if size > limits.MAX_STEP_BYTES:
        raise ImportError_("too_large", f"file is {size} bytes, limit is {limits.MAX_STEP_BYTES}")
    with open(path, "rb") as f:
        head = f.read(4096)
    text = head.lstrip(b"\xef\xbb\xbf").lstrip()
    if not text.startswith(b"ISO-10303-21;"):
        raise ImportError_("not_step", "file does not start with ISO-10303-21; (STEP Part 21 header)")
    if b"HEADER;" not in text:
        raise ImportError_("not_step", "STEP header section missing")
    with open(path, "rb") as f:
        data = f.read()
    what, shapes = damage(data)
    if shapes:
        raise ImportError_("damaged", what)
    return what is not None, not FINE_NUMBER.search(data)


def _expect_rounding(reader: STEPCAFControl_Reader, unit: float) -> None:
    """Some files declare an accuracy of 1e-7 mm although their numbers have 6 decimals. The kernel
    then does not see that an edge ends at the tip of a cone or the pole of a sphere. It gives that
    face a wrong outline or splits it, and volume and area can be 1 % off."""
    model = reader.Reader().StepModel()
    for i in range(1, model.NbEntities() + 1):
        entity = model.Value(i)
        if isinstance(entity, StepBasic_UncertaintyMeasureWithUnit):
            entity.SetValueComponent(max(entity.ValueComponent(), limits.LIN_TOL / unit))


def _label_name(label: TDF_Label) -> str:
    attr = TDataStd_Name()
    if label.FindAttribute(TDataStd_Name.GetID_s(), attr):
        return attr.Get().ToExtString()
    return ""


def _label_color(label: TDF_Label, color_tool: XCAFDoc_ColorTool) -> list[float] | None:
    c = Quantity_Color()
    for kind in (XCAFDoc_ColorSurf, XCAFDoc_ColorGen, XCAFDoc_ColorCurv):
        if XCAFDoc_ColorTool.GetColor_s(label, kind, c):
            return [round(c.Red(), 4), round(c.Green(), 4), round(c.Blue(), 4)]
    shape = XCAFDoc_ShapeTool.GetShape_s(label)
    for kind in (XCAFDoc_ColorSurf, XCAFDoc_ColorGen):
        if color_tool.GetColor(shape, kind, c):
            return [round(c.Red(), 4), round(c.Green(), 4), round(c.Blue(), 4)]
    return None


def location_matrix(loc: TopLoc_Location) -> list[float]:
    t = loc.Transformation()
    m = []
    for r in range(1, 4):
        for c in range(1, 5):
            m.append(t.Value(r, c))
    m.extend([0.0, 0.0, 0.0, 1.0])
    return [0.0 if abs(v) < 1e-15 else v for v in m]


def brep_sha256(shape: TopoDS_Shape) -> str:
    """Hash of the kernel's binary B-rep, without triangulation. Equal hashes mean
    identical kernel data; different hashes say nothing about geometric difference."""
    buf = io.BytesIO()
    BinTools.Write_s(shape, buf, False, False, BinTools_FormatVersion.BinTools_FormatVersion_CURRENT)
    return hashlib.sha256(buf.getvalue()).hexdigest()


def _product_meta(label: TDF_Label, shape_tool: XCAFDoc_ShapeTool) -> dict[str, str]:
    nd = shape_tool.GetNamedProperties(label, False)
    out: dict[str, str] = {}
    if nd is None:
        return out
    for k in ("ProductID", "ProductName", "Description", "ProductDefinition"):
        key = TCollection_ExtendedString(k)
        if nd.HasString(key):
            v = nd.GetString(key).ToExtString().strip()
            if v:
                out[k] = v
    return out


def _instance_name(label: TDF_Label) -> str:
    # XDE names unnamed occurrences after their label entry, e.g. "=>[0:1:1:2]".
    n = _label_name(label)
    return "" if n.startswith("=>[") else n


def read_step(path: str) -> Extraction:
    damaged, rounded = verify_step_file(path)
    file_hash = sha256_file(path)
    warnings: list[str] = []

    # Geometry is normalised to millimetres whatever unit the file declares.
    Interface_Static.SetCVal_s("xstep.cascade.unit", "MM")

    app = XCAFApp_Application.GetApplication_s()
    doc = TDocStd_Document(TCollection_ExtendedString("XmlXCAF"))
    app.InitDocument(doc)

    reader = STEPCAFControl_Reader()
    reader.SetColorMode(True)
    reader.SetNameMode(True)
    reader.SetLayerMode(False)
    reader.SetPropsMode(True)
    reader.SetProductMetaMode(True)
    status = reader.ReadFile(path)
    if status != IFSelect_RetDone:
        raise ImportError_("parse_failed", f"STEP reader returned status {int(status)}")

    lengths, angles, solid = (Sequence_TCollection_AsciiString() for _ in range(3))
    units: list[str] = []
    try:
        reader.Reader().FileUnits(lengths, angles, solid)
        units = sorted({lengths.Value(i).ToCString() for i in range(1, lengths.Length() + 1)})
    except Exception:
        warnings.append("could not read declared file units")

    if rounded and len(units) == 1 and units[0].lower() in UNIT_MM:
        _expect_rounding(reader, UNIT_MM[units[0].lower()])
    if not reader.Transfer(doc):
        raise ImportError_("transfer_failed", "STEP transfer to XDE document failed")

    shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    color_tool = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())

    free = Sequence_TDF_Label()
    shape_tool.GetFreeShapes(free)
    if free.Length() == 0:
        raise ImportError_("no_shapes", "file contains no top-level shapes")

    definitions: dict[str, Definition] = {}
    instances: list[Instance] = []
    entry_to_key: dict[str, str] = {}

    def entry(label: TDF_Label) -> str:
        from OCP.TDF import TDF_Tool
        from OCP.TCollection import TCollection_AsciiString

        s = TCollection_AsciiString()
        TDF_Tool.Entry_s(label, s)
        return s.ToCString()

    def visit(label: TDF_Label) -> str:
        e = entry(label)
        if e in entry_to_key:
            return entry_to_key[e]
        if len(definitions) >= limits.MAX_DEFINITIONS:
            raise ImportError_("too_many_definitions", f"more than {limits.MAX_DEFINITIONS} definitions")
        key = f"d{len(definitions)}"
        entry_to_key[e] = key
        is_asm = XCAFDoc_ShapeTool.IsAssembly_s(label)
        shape = XCAFDoc_ShapeTool.GetShape_s(label)
        meta = _product_meta(label, shape_tool)
        d = Definition(
            key=key,
            name=_label_name(label) or meta.get("ProductName", ""),
            kind="assembly" if is_asm else "part",
            source_id=meta.get("ProductID"),
            color=_label_color(label, color_tool),
        )
        definitions[key] = d
        if is_asm:
            comps = Sequence_TDF_Label()
            XCAFDoc_ShapeTool.GetComponents_s(label, comps, False)
            for i in range(1, comps.Length() + 1):
                comp = comps.Value(i)
                ref = TDF_Label()
                if not XCAFDoc_ShapeTool.GetReferredShape_s(comp, ref):
                    warnings.append(f"component {entry(comp)} has no referred shape")
                    continue
                child = visit(ref)
                if len(instances) >= limits.MAX_INSTANCES:
                    raise ImportError_("too_many_instances", f"more than {limits.MAX_INSTANCES} instances")
                instances.append(
                    Instance(
                        key=f"i{len(instances)}",
                        parent=key,
                        child=child,
                        name=_instance_name(comp),
                        source_id=None,
                        transform=location_matrix(XCAFDoc_ShapeTool.GetLocation_s(comp)),
                    )
                )
        else:
            d.shape = shape
            d.brep_sha256 = brep_sha256(shape)
        return key

    roots = [visit(free.Value(i)) for i in range(1, free.Length() + 1)]
    return Extraction(
        file_sha256=file_hash,
        file_bytes=os.path.getsize(path),
        file_units=units,
        roots=roots,
        definitions=definitions,
        instances=instances,
        warnings=warnings,
        damaged=damaged,
    )
