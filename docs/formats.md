# Formats and limits

This guide describes Studio and `main`. The [workflow in the README](../README.md#on-pull-requests) pins an older commit, which reads STEP, IGES, BREP, STL, OBJ, 3MF, GLB, glTF, DAE, URDF, Xacro and text (ASCII) DXF.

**Beta** types are still being tested, often because the format is closed or hard to read. Also check important results yourself.

| Files | What is compared | Left out or refused |
| --- | --- | --- |
| STEP (`.step`, `.stp`) | Assembly, placement, shape, quantity and colors | See [STEP](#step-iges-and-brep) |
| IGES (`.iges`, `.igs`), BREP | Shape and placement | Names and hierarchy depend on the program that wrote the file |
| FreeCAD (`.fcstd`) | Parts, folders, links and placements, as last saved | See [FreeCAD](#freecad) |
| STL, OBJ, PLY | Surfaces | See [meshes](#meshes) |
| 3MF | Build items, components, placements and units | See [3MF](#3mf) |
| GLB, glTF, DAE | Meshes and their placement | See [glTF and DAE](#gltf-and-dae) |
| Rhino (`.3dm`, Beta) | Objects, layers, blocks, shape, placement and display colors | See [Rhino files](#rhino-files) |
| IFC (Beta) | Objects of a building with storey, type, shape, placement, color and properties | See [IFC files](#ifc-files) |
| URDF, expanded Xacro, Gazebo SDF, MuJoCo (`.xml`) | Links or bodies, joints, limits, axes, mass and inertia | See [robots](#robots) |
| DXF, DWG (Beta), SVG, LightBurn (`.lbrn2`, `.lbrn`, Beta) | Lines, arcs, curves, outlines and blocks by layer | See [drawings](drawings.md) |
| Gerber (`.gbr`, `.ger`, `.gtl`, `.gbl`, `.gts`, `.gbs`, `.gto`, `.gbo`, `.gtp`, `.gbp`, `.gko`, `.gm1`, `.g1` to `.g4`), drill (`.drl`, `.xln`) | Pads, tracks, areas, holes and slots of one layer | See [Gerber and drill files](boards.md#gerber-and-drill-files) |
| KiCad boards (`.kicad_pcb`) and schematics (`.kicad_sch`, older `.sch`) | Parts, tracks, vias, zones, symbols, wires and connections | See [boards](boards.md#kicad-boards) and [schematics](boards.md#kicad-schematics) |
| Eagle boards (`.brd`) and schematics (`.sch`) | The same, on all sheets | See [Eagle](boards.md#eagle-boards-and-schematics) |
| GDSII (`.gds`, `.gdsii`, `.gds2`) | Shapes, paths, texts and placed cells, for each cell and layer | See [chip layouts](boards.md#chip-layouts) |

Export SolidWorks, Fusion and Onshape designs as STEP, both versions from the same configuration and origin.

## Which files go together

Compare two files of the same kind. 3D models of different formats can be compared, such as a STEP plate and its STL print. Drawings pair with drawings, and robots with robots, but SDF only with SDF and MuJoCo only with MuJoCo. Boards and schematics must come from the same program. Gerber files pair with Gerber files and drill files with drill files.

## Limits

- A file can have up to 100 MB. A binary STL on your device can have up to four million triangles, about 200 MB. A DWG can have up to 20 MB, a binary DXF up to 100 MB when written as text, and the models in a 3MF up to 200 MB when unpacked.
- A 3D model can have up to 5,000 parts and four million triangles.
- The CAD kernel can use 2 GB of memory in the browser. A large assembly can reach that first. Then export the same part of it from both versions, with the same origin and units.
- With a STEP, IGES, BREP or FreeCAD file, a comparison stops after six minutes, or after two without progress. Without one, it stops after two minutes, or after one without progress. Such files of more than 40 MB together get more time.

For STEP, IGES, BREP and FreeCAD you can set how finely the browser draws curved faces: Ultra (0.01 mm), High (0.02 mm), Standard (0.1 mm) or Coarse (0.25 mm). Auto, the default, picks one by the size of the files and the free memory. `review.mjs` and the Action use Standard.

## Damaged files

A file that is visibly cut off or damaged is refused, because its missing parts would look removed. When a STEP file only lacks other data, such as a color, the files are compared and the report says that one is damaged. Not every cut can be seen, for example one between two faces of an OBJ.

A file of another type than its ending says, such as a STEP file named `.iges`, is read as what it holds when its first bytes show it, and the report says so. STL, OBJ, 3MF, DAE and some other types do not show it. A STEP, IGES, BREP or OBJ file that holds something else, such as noise, is refused as such, and the error page of a website is called a web page.

## Read the result

Orange marks where sampled surfaces differ by more than the threshold, 0.15 mm by default. Select a row to see the largest distance. Volume, area and moments are compared as well, so a part can be listed as reshaped without an orange place.

- **Smaller differences** are not listed, but the result says how large they are. Very small ones are left out as rounding: 0.001 mm at 100 mm, 0.01 mm at 1 m and 0.1 mm at 10 m from the origin.
- **Small holes.** Points are about 1 mm apart, so a hole of about 2 mm or smaller can be missed. When the parts have more than about 0.7 m² of surface, the points can be further apart. The report then says how large a hole could be missed.
- **Curved faces.** A mesh cuts a curve into flat facets, and an export with other settings has other facets. When that could explain a difference, the result says so. When a small edit could hide between coarse facets, the part is listed as **Shape inconclusive**. Export both versions with the same settings.
- **Not certain.** On a curved face of a STEP, IGES or BREP file, the browser sometimes cannot tell whether the difference is above the threshold (`cad_threshold_unverified`). The coverage is then inconclusive. Choose a finer precision. For STEP you can also use `compair diff` or the GitHub Action, which check exactly.
- **Distances.** The largest distance describes the sampled points, not how far a feature moved. The distance of a part that moved is that of its centre of mass. A volume is only shown when both meshes are closed.
- **Colors.** A part with other colors is listed in STEP, IGES, 3DM, IFC and DAE without textures. Of a reshaped part no color is compared.
- **Another size.** A hint says when one file is 10, 25.4 or 1,000 times as large, which usually means another unit, and when two parts share almost no surface.

Use the threshold to look for changes. It does not check tolerances.

## STEP, IGES and BREP

The `compair` command and the GitHub Action check STEP pairs [exactly](geometry.md). The browser compares triangles that it makes itself. When both files are STEP, it looks up the faces of a part in both files before it lists the part as reshaped, and names its round holes, such as `hole 7.25 → 7.55 mm`. A round wall counts as a hole when it goes at least 240° around its axis.

- Parts of an assembly that are STEP files of their own are not opened, and the report says so. Export the assembly as one file.
- STEP in XML, compressed IGES and binary BREP cannot be read.
- Many programs write loose surfaces to an IGES file and no solids. The groups in the file then say which surfaces are one part. Without groups, surfaces that meet at their corners are one part.
- A solid in an IGES file can have a matrix that moves it. It is not applied, and the report says so.
- A BREP has no unit and is read in millimetres, unless you choose another one.

## FreeCAD

Objects that are hidden in both files are left out. One that only one file hides is still compared. Sketches, planes and construction steps are not parts. A file that a script saved without a view shows every finished object. Colors, mesh objects, link arrays and parts in other FreeCAD files are not compared.

## Meshes

STL, OBJ and PLY have no unit, so choose it on each side. Compared with one STL or PLY, an assembly becomes one surface without a list of parts.

- **STL.** ASCII files are read with all their bodies.
- **OBJ.** Loose lines, points and curves are counted, and the report says when they differ. Free-form surfaces are refused. Colors are not compared.
- **PLY.** The file needs faces. Point clouds and triangle strips are refused. Colors are not compared.

## 3MF

Projects from Bambu Studio, OrcaSlicer and PrusaSlicer open too. All plates are compared together, each part where it stands.

- Items that are switched off for printing are counted and left out.
- Negative parts, modifiers and volumes for supports are counted, and the report says how many differ.
- Beam lattices are counted, not measured. Colors and slicer settings are not compared.
- A file that needs another extension than the one for models in several files is refused.

## glTF and DAE

Each glTF node with a mesh is one part, whatever its materials. Only the default scene is compared, and the report says so when there are more.

- Put everything in one file. A glTF with a second file is refused, and an image in another file is not opened.
- A model with bones or animations is compared at rest, and one with morph targets in the pose that the file stores. The report says so. More than four bones for one corner are refused, and so are morph targets in a DAE.
- Textures and materials are not part of the comparison of shapes. The report says on how many parts they differ.
- Quantized and meshopt files are read, up to 100 MB when unpacked. Draco files are refused, and so is a file with an extension that is unknown or can change shape or place.
- Lines and points are counted, and the report says when they differ.
- A DAE needs triangles or polylists. Strips, fans and `polygons` elements with more than one polygon are refused.
- A DAE that is written Z-up keeps its coordinates beside other Z-up files, such as STL or STEP. Beside any other file it is turned to Y-up, as in glTF.

## Robots

Choose two robot descriptions, such as [arm-v1.urdf](../site/public/examples/arm-v1.urdf) and [arm-v2.urdf](../site/public/examples/arm-v2.urdf). The preview shows simple shapes and the joints at zero. Meshes are not opened: their paths and scales are compared. Compare the meshes themselves separately. When a model or the origin of a URDF joint moved, the links that stand on it are shown in color too. What hangs on those links stays gray.

- **No change:** default values, another order of visual and collision elements, and rounding, such as 0.0000005 m or rad.
- **Counted only:** materials, sensors, plugins, transmissions, lights, contact, physics and world settings. The report says when they differ. Materials in URDF and Xacro are not compared or counted.
- **URDF and Xacro.** A joint with a new name between the same two links is listed as renamed.
- **SDF.** SDFormat 1.3 to 1.12, with one model or one world. Poses, frames, nested models and the second axis of a joint are compared too. The same pose in another frame, in degrees or as a quaternion is no change. A model that the file includes is one item with its address, name and pose. The included file is not opened, and the report says so. A joint that leads to a part inside an include is compared, but not drawn. When anything else stands on such a part, or on an include without a pose, the file is refused.
- **MuJoCo.** Values from default classes are worked out first. Geoms, sites, and the paths and scales of meshes are compared too. Planes, meshes and height fields are compared, but not drawn. Actuators, tendons, cameras, flexible, composite and replicated bodies are only counted. Global coordinates and scaled frames are refused.

Macros, and includes in Xacro and MuJoCo, are not expanded. A file with them is refused. Expand them first, in a workspace that you trust. Expand an SDF in the same way to compare what its includes hold. The `compile` tool comes with MuJoCo.

```sh
xacro robot.urdf.xacro > robot.urdf
gz sdf -p model.sdf > expanded.sdf
compile scene.xml expanded.xml
```

Of the XML files, the Action on `main` only takes MuJoCo models.

## Rhino files

A 3DM file is read with openNURBS, the library of the makers of Rhino. It can read surfaces but makes no triangles for them, so Compair uses the meshes that Rhino saved in the file.

- **Same surface, other mesh.** When the surface data of an object is equal in both files, it is no change, even if it was meshed with other settings or only one file has the mesh. When the data differ and the meshes show no change above the threshold, the report says so.
- **No saved mesh.** An object with surfaces but without a mesh cannot be drawn. The report counts such objects and says whether they differ. The files are refused when nothing can be drawn, or when nobody can tell which object in the other file is the same one. Shade the view in Rhino and save without **Save Small**, or export a STEP file.
- **Objects.** They are matched by the id that Rhino keeps. With new ids, name, place and shape decide. A SubD is measured on its smooth surface. Block instances are placed with all nested blocks.
- **Hidden objects.** What both files hide, by itself or by its layer, is left out and counted. An object that only one file hides is still compared. With new ids, it has to be at the same place and on the same layer for that.
- **Counted only.** Curves, points, annotations, hatches, lights, clipping planes and objects on a layout are counted, and the report says when they differ. So are blocks that are linked to another file: that file is not opened.
- **Units.** Lengths are converted from the unit of the file. A file without a unit is read in millimeters, and the report says so. A custom unit is refused.

Display colors are compared. Materials, textures, user text, views and the history of an object are not. A file that is cut off or damaged is refused, also when openNURBS would only skip the objects that it cannot read. Blocks are counted with all their copies, and more than 50,000 objects are refused. On `main`, the GitHub Action reads Rhino files in the same way. Add their extension to the `paths` of the workflow.

## IFC files

Revit, ArchiCAD, Tekla and most other building programs export it. Export both versions with the same settings. IFC2x3, IFC4 and IFC4.3 with its drafts are read, with openings cut out of walls and slabs.

- **Objects.** They are matched by GlobalId. Without a shared id, name, place and shape decide. The building, the storey and the object that holds it make the path of an object.
- **Curves.** Full circles are drawn with about 30 sides in both files, so an unchanged curve is no change. When one export writes a curve and the other one writes flat faces for it, the shape can be listed as changed.
- **Properties.** Names, IFC types, property sets, quantities and material names are compared. Up to 100 changed values are listed. When there are more, the report gives their number. Numbers that agree to about six digits are equal. When the files use other units, the numbers are not compared, and the report says so.
- **Counted only.** Spaces, grids, annotations, alignments, ports, virtual elements, map references and objects without a shape are counted, and the report says when they differ. So are objects, faces and placements that cannot be read, such as some free-form surfaces and places along an alignment. The coverage is then marked as partial.
- **Refused.** The XML form, files that are cut off or lack data of a shape, files where nothing can be drawn, and files with more than 5,000 drawn objects. Export one storey or one discipline then.

Textures, layers, schedules, costs and classifications are not compared. On `main`, the GitHub Action reads IFC files in the same way. Add their extension to the `paths` of the workflow.

## Command line

[AGENTS.md](../AGENTS.md#compare-other-files-locally) has the command that runs the browser's comparison in a terminal, and the [exit codes](../AGENTS.md#exit-codes).
