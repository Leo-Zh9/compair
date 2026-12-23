"""Shapes for made.py, and writers for the formats that the site reads. All sizes are in millimeters."""
import json
import math
import struct
import zipfile

import numpy as np
from OCP.BRep import BRep_Builder, BRep_Tool
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon, BRepBuilderAPI_Transform
from OCP.BRepFilletAPI import BRepFilletAPI_MakeFillet
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakePrism
from OCP.BRepTools import BRepTools
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.IGESCAFControl import IGESCAFControl_Writer
from OCP.Interface import Interface_Static
from OCP.STEPCAFControl import STEPCAFControl_Writer
from OCP.STEPControl import STEPControl_AsIs
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_REVERSED, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS, TopoDS_Compound
from OCP.XCAFApp import XCAFApp_Application
from OCP.XCAFDoc import XCAFDoc_DocumentTool

X, Z = (1, 0, 0), (0, 0, 1)
# The largest distance and the largest angle of a mesh, as CAD programs offer them.
FINENESS = {"fine": (.01, .1), "high": (.03, .17), "medium": (.06, .26), "default": (.1, .5), "coarse": (.2, .52)}


def box(x, y, z, at=(0, 0, 0)):
    return BRepPrimAPI_MakeBox(gp_Pnt(*map(float, at)), float(x), float(y), float(z)).Shape()


def cyl(r, h, at=(0, 0, 0), along=Z):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*map(float, at)), gp_Dir(*map(float, along))), float(r), float(h)).Shape()


def cut(shape, *tools):
    for tool in tools:
        shape = BRepAlgoAPI_Cut(shape, tool).Shape()
    return shape


def fuse(shape, *tools):
    for tool in tools:
        shape = BRepAlgoAPI_Fuse(shape, tool).Shape()
    return shape


def together(shapes):
    builder, whole = BRep_Builder(), TopoDS_Compound()
    builder.MakeCompound(whole)
    for shape in shapes:
        builder.Add(whole, shape)
    return whole


def pieces(shape):
    solids, count = TopExp_Explorer(shape, TopAbs_SOLID), 0
    while solids.More():
        count += 1
        solids.Next()
    return count


def mirrored(shape):
    t = gp_Trsf()
    t.SetMirror(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)))
    return BRepBuilderAPI_Transform(shape, t, True).Shape()


def rounded(shape, r):
    fillet, edges = BRepFilletAPI_MakeFillet(shape), TopExp_Explorer(shape, TopAbs_EDGE)
    while edges.More():
        fillet.Add(float(r), TopoDS.Edge(edges.Current()))
        edges.Next()
    return fillet.Shape()


def prism(points, h):
    outline = BRepBuilderAPI_MakePolygon()
    for x, y in points:
        outline.Add(gp_Pnt(float(x), float(y), 0.))
    outline.Close()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(outline.Wire()).Face(), gp_Vec(0, 0, float(h))).Shape()


def location(x, y, z, angle=0):
    turn, shift = gp_Trsf(), gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), angle)
    shift.SetTranslation(gp_Vec(x, y, z))
    shift.Multiply(turn)
    return TopLoc_Location(shift)


# Every writer takes a list of (name, shape or mesh, place). Parts with the same name are copies.
def document(parts):
    doc = TDocStd_Document(TCollection_ExtendedString("XmlXCAF"))
    XCAFApp_Application.GetApplication_s().InitDocument(doc)
    tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    name = lambda label, text: TDataStd_Name.Set_s(label, TCollection_ExtendedString(text))
    top, known = tool.NewShape(), {}
    name(top, "machine")
    for part, shape, at in parts:
        if part not in known:
            known[part] = tool.AddShape(shape, False)
            name(known[part], part)
        name(tool.AddComponent(top, known[part], location(*at)), part)
    tool.UpdateAssemblies()
    return doc


def write_step(path, parts, schema="AP214IS", unit="MM"):
    Interface_Static.SetCVal_s("write.step.schema", schema)
    Interface_Static.SetCVal_s("write.step.unit", unit)
    writer = STEPCAFControl_Writer()
    writer.Transfer(document(parts), STEPControl_AsIs)
    assert writer.Write(str(path)) == IFSelect_RetDone


def write_iges(path, parts):
    writer = IGESCAFControl_Writer()
    writer.Transfer(document(parts))
    writer.ComputeModel()
    assert writer.Write(str(path))


def write_brep(path, parts):
    for _, shape, _ in parts:
        BRepTools.Clean_s(shape)
    assert BRepTools.Write_s(together([shape.Moved(location(*at)) for _, shape, at in parts]), str(path))


def mesh(shape, distance, angle):
    """The corners of all triangles, as an array of n x 3 x 3."""
    BRepTools.Clean_s(shape)
    BRepMesh_IncrementalMesh(shape, distance, False, angle, False)
    faces, found = TopExp_Explorer(shape, TopAbs_FACE), []
    while faces.More():
        face, place = TopoDS.Face(faces.Current()), TopLoc_Location()
        part = BRep_Tool.Triangulation_s(face, place)
        nodes = [part.Node(i).Transformed(place.Transformation()) for i in range(1, part.NbNodes() + 1)]
        triangles = np.array([part.Triangle(i).Get() for i in range(1, part.NbTriangles() + 1)]) - 1
        if face.Orientation() == TopAbs_REVERSED:
            triangles = triangles[:, ::-1]
        found.append(np.array([[p.X(), p.Y(), p.Z()] for p in nodes])[triangles])
        faces.Next()
    return np.round(np.vstack(found), 5)


def matrix(x, y, z, angle=0):
    c, s = math.cos(angle), math.sin(angle)
    return np.array([[c, -s, 0, x], [s, c, 0, y], [0, 0, 1, z]])


def placed(triangles, at):
    m = matrix(*at)
    return triangles @ m[:, :3].T + m[:, 3]


def indexed(triangles, order=None):
    """Corners and triangles. With order they are numbered as another program would do it."""
    corners, index = np.unique(triangles.reshape(-1, 3), axis=0, return_inverse=True)
    index = index.reshape(-1, 3)
    if order is not None:
        mixed, number = order.permutation(len(corners)), np.empty(len(corners), int)
        number[mixed] = np.arange(len(corners))
        corners, index = corners[mixed], number[index][order.permutation(len(index))]
    return corners, index


def write_stl(path, meshes, order=None):
    triangles = np.vstack([placed(m, at) for _, m, at in meshes])
    if order is not None:
        triangles = triangles[order.permutation(len(triangles))]
    records = np.zeros(len(triangles), dtype=[("normal", "<f4", 3), ("corners", "<f4", (3, 3)), ("rest", "<u2")])
    records["corners"] = triangles
    path.write_bytes(b"\0" * 80 + struct.pack("<I", len(triangles)) + records.tobytes())


def write_obj(path, meshes, order=None):
    first, lines = 1, []
    for name, m, at in meshes:
        corners, index = indexed(placed(m, at), order)
        lines += ["o " + name] + ["v %.6f %.6f %.6f" % tuple(p) for p in corners]
        lines += ["f %d %d %d" % tuple(t + first) for t in index]
        first += len(corners)
    path.write_text("\n".join(lines) + "\n")


def write_3mf(path, meshes, order=None):
    schemas, head = "http://schemas.openxmlformats.org/package/2006/", '<?xml version="1.0" encoding="UTF-8"?>'
    objects, items, ids = [], [], {}
    for name, m, at in meshes:
        if name not in ids:
            corners, index = indexed(m, order)
            ids[name] = len(ids) + 1
            points = "".join('<vertex x="%.5f" y="%.5f" z="%.5f"/>' % tuple(p) for p in corners)
            triangles = "".join('<triangle v1="%d" v2="%d" v3="%d"/>' % tuple(t) for t in index)
            objects.append(f'<object id="{ids[name]}" type="model" name="{name}"><mesh><vertices>{points}</vertices>'
                           f"<triangles>{triangles}</triangles></mesh></object>")
        transform = " ".join("%.6f" % x for x in matrix(*at).T.reshape(-1))
        items.append(f'<item objectid="{ids[name]}" transform="{transform}"/>')
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as package:
        package.writestr("[Content_Types].xml", (
            f'{head}<Types xmlns="{schemas}content-types">'
            '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>'))
        package.writestr("_rels/.rels", (
            f'{head}<Relationships xmlns="{schemas}relationships"><Relationship Target="/3D/3dmodel.model" Id="r0" '
            'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'))
        package.writestr("3D/3dmodel.model", (
            f'{head}<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
            f'<resources>{"".join(objects)}</resources><build>{"".join(items)}</build></model>'))


def write_glb(path, meshes, order=None):
    """In meters, as the format wants it."""
    data, views, accessors, models, nodes, ids = b"", [], [], [], [], {}
    for name, m, at in meshes:
        if name not in ids:
            corners, index = indexed(m, order)
            corners, index = (corners / 1000).astype("<f4"), index.astype("<u4").reshape(-1)
            ids[name] = len(models)
            views += [{"buffer": 0, "byteOffset": len(data), "byteLength": corners.nbytes, "target": 34962},
                      {"buffer": 0, "byteOffset": len(data) + corners.nbytes, "byteLength": index.nbytes, "target": 34963}]
            accessors += [{"bufferView": len(views) - 2, "componentType": 5126, "count": len(corners), "type": "VEC3",
                           "min": corners.min(0).tolist(), "max": corners.max(0).tolist()},
                          {"bufferView": len(views) - 1, "componentType": 5125, "count": len(index), "type": "SCALAR"}]
            data += corners.tobytes() + index.tobytes()
            primitive = {"attributes": {"POSITION": len(accessors) - 2}, "indices": len(accessors) - 1}
            models.append({"name": name, "primitives": [primitive]})
        x, y, z, angle = (*at, 0)[:4]
        nodes.append({"name": name, "mesh": ids[name], "translation": [x / 1000, y / 1000, z / 1000],
                      "rotation": [0, 0, math.sin(angle / 2), math.cos(angle / 2)]})
    text = json.dumps({
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes,
        "meshes": models, "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(data)}],
    }).encode()
    text += b" " * (-len(text) % 4)
    path.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(data))
                     + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(data), b"BIN\0") + data)


def write_dae(path, meshes, order=None):
    numbers = lambda values: " ".join("%.6f" % x for x in values.reshape(-1))
    geometries, nodes, ids = [], [], {}
    for name, m, at in meshes:
        if name not in ids:
            corners, index = indexed(m, order)
            g = ids[name] = f"g{len(ids)}"
            axes = "".join(f'<param name="{axis}" type="float"/>' for axis in "XYZ")
            geometries.append(
                f'<geometry id="{g}" name="{name}"><mesh><source id="{g}p">'
                f'<float_array id="{g}a" count="{3 * len(corners)}">{numbers(corners)}</float_array><technique_common>'
                f'<accessor source="#{g}a" count="{len(corners)}" stride="3">{axes}</accessor></technique_common></source>'
                f'<vertices id="{g}v"><input semantic="POSITION" source="#{g}p"/></vertices><triangles count="{len(index)}">'
                f'<input semantic="VERTEX" source="#{g}v" offset="0"/><p>{" ".join(map(str, index.reshape(-1)))}</p>'
                "</triangles></mesh></geometry>")
        nodes.append(f'<node name="{name}"><matrix>{numbers(matrix(*at))} 0 0 0 1</matrix>'
                     f'<instance_geometry url="#{ids[name]}"/></node>')
    path.write_text(
        '<?xml version="1.0"?><COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset>'
        '<unit name="millimeter" meter="0.001"/><up_axis>Z_UP</up_axis></asset>'
        f'<library_geometries>{"".join(geometries)}</library_geometries><library_visual_scenes><visual_scene id="s">'
        f'{"".join(nodes)}</visual_scene></library_visual_scenes>'
        '<scene><instance_visual_scene url="#s"/></scene></COLLADA>')


def write_dxf(path, entities, handle=0x30, order=None, start=0, unit=4, digits=6):
    """Entities are (type, layer, numbers), an outline has (x, y, bulge) for each corner. Start is its first corner."""
    codes = {"CIRCLE": "10 20 40", "LINE": "10 20 11 21", "ARC": "10 20 40 50 51"}
    entities = list(entities)
    if order:
        order.shuffle(entities)
    lines = ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", str(unit), "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES"]
    for i, (kind, layer, *values) in enumerate(entities):
        lines += ["0", kind, "5", "%X" % (handle + i), "8", layer]
        if kind == "LWPOLYLINE":
            corners = values[0][start:] + values[0][:start]
            lines += ["90", str(len(corners)), "70", "1"]
            for x, y, bulge in corners:
                lines += ["10", f"{x:.{digits}f}", "20", f"{y:.{digits}f}"] + (["42", f"{bulge:.{digits}f}"] if bulge else [])
        else:
            for code, value in zip(codes[kind].split(), values):
                lines += [code, f"{value:.{digits}f}"]
    path.write_text("\n".join([*lines, "0", "ENDSEC", "0", "EOF"]) + "\n")


def write_urdf(path, links, reverse=False, tight=False):
    parts, joints = [], []
    numbers = lambda values: " ".join(map(str, values))
    for i, link in enumerate(links):
        body = f'<origin xyz="0 0 0" rpy="0 0 0"/><geometry><box size="{numbers(link["size"])}"/></geometry>'
        parts.append(f'<link name="{link["name"]}"><inertial><mass value="{link["mass"]}"/>'
                     '<inertia ixx="0.01" ixy="0" ixz="0" iyy="0.01" iyz="0" izz="0.01"/></inertial>'
                     f"<visual>{body}</visual><collision>{body}</collision></link>")
        if i:
            joints.append(f'<joint name="joint{i}" type="revolute"><parent link="{links[i - 1]["name"]}"/>'
                          f'<child link="{link["name"]}"/><origin xyz="{numbers(link["at"])}" rpy="0 0 0"/>'
                          f'<axis xyz="{link["axis"]}"/><limit effort="{link["effort"]}" lower="{link["lower"]}" '
                          f'upper="{link["upper"]}" velocity="2"/></joint>')
    lines = [*joints[::-1], *parts[::-1]] if reverse else [*parts, *joints]
    path.write_text('<?xml version="1.0"?>\n<robot name="arm">' + ("" if tight else "\n  ").join(["", *lines]) + "\n</robot>\n")


CAD = {"step": write_step, "iges": write_iges, "brep": write_brep}
MESH = {"stl": write_stl, "obj": write_obj, "3mf": write_3mf, "glb": write_glb, "dae": write_dae}


def write(path, parts, fineness="default", order=None, **options):
    kind = path.suffix[1:]
    if kind in CAD:
        return CAD[kind](path, parts, **options)
    known = {}
    for name, shape, _ in parts:
        if name not in known:
            known[name] = mesh(shape, *FINENESS[fineness])
    MESH[kind](path, [(name, known[name], at) for name, _, at in parts], order)
