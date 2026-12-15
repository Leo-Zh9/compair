"""Builds a spec from model.py in FreeCAD and exports it as a STEP assembly.

Runs inside FreeCAD's Python (freecadcmd). Part definitions become Part::Feature
objects, assemblies become App::Part containers, and every placement is an App::Link,
so a definition used many times is exported once.
"""

from __future__ import annotations

import FreeCAD as App
import Import
import Part

from model import rot_matrix


def _holes(shape, holes, axis):
    for x, y, r in holes:
        if axis == "z":
            cutter = Part.makeCylinder(r, 1000, App.Vector(x, y, -500))
        else:  # through the vertical leg of an L bracket, along y
            cutter = Part.makeCylinder(r, 1000, App.Vector(x, -500, y), App.Vector(0, 1, 0))
        shape = shape.cut(cutter)
    return shape


def build_shape(s: dict):
    k = s["kind"]
    if k == "box":
        shape = _holes(Part.makeBox(s["l"], s["w"], s["h"]), s.get("holes", []), "z")
    elif k == "cyl":
        shape = Part.makeCylinder(s["r"], s["h"])
    elif k == "tube":
        shape = Part.makeCylinder(s["ro"], s["h"]).cut(Part.makeCylinder(s["ri"], s["h"]))
    elif k == "lbracket":
        flat = Part.makeBox(s["l"], s["w"], s["t"])
        wall = Part.makeBox(s["l"], s["t"], s["w"])
        shape = _holes(flat.fuse(wall).removeSplitter(), s.get("holes", []), "y")
    else:
        raise ValueError(k)
    if s.get("mirror"):
        shape = shape.mirror(App.Vector(s.get("l", 0) / 2, 0, 0), App.Vector(1, 0, 0))
    return shape


def placement(c):
    m = rot_matrix(*c["rot"])
    mat = App.Matrix(m[0][0], m[0][1], m[0][2], c["pos"][0],
                     m[1][0], m[1][1], m[1][2], c["pos"][1],
                     m[2][0], m[2][1], m[2][2], c["pos"][2],
                     0, 0, 0, 1)
    return App.Placement(mat)


def export(spec: dict, path: str, scheme: str = "AP214IS", nurbs: bool = False) -> None:
    """Call model.finalize(spec) first so every instance has its export_name."""
    doc = App.newDocument("fixture")
    objs = {}
    for pid, p in spec["parts"].items():
        o = doc.addObject("Part::Feature", f"P_{pid}")
        shape = build_shape(p["shape"])
        o.Shape = shape.toNurbs() if nurbs else shape
        o.Label = p["name"]
        if hasattr(o, "ViewObject") and o.ViewObject is not None:
            o.ViewObject.ShapeColor = tuple(p["color"])
        objs[pid] = o

    built: dict[str, object] = {}

    def build_asm(aid):
        if aid in built:
            return built[aid]
        a = spec["assemblies"][aid]
        container = doc.addObject("App::Part", f"A_{aid}")
        container.Label = a["name"]
        built[aid] = container
        for c in a["children"]:
            ref = c["ref"]
            target = objs[ref] if ref in objs else build_asm(ref)
            link = doc.addObject("App::Link", "L_" + c["iid"].replace(".", "_"))
            link.LinkedObject = target
            link.Placement = placement(c)
            link.Label = c["export_name"]
            container.addObject(link)
        return container

    root = build_asm(spec["root"])
    doc.recompute()
    param = App.ParamGet("User parameter:BaseApp/Preferences/Mod/Import/hSTEP")
    param.SetString("Scheme", scheme)
    Import.export([root], path)
    App.closeDocument(doc.Name)
