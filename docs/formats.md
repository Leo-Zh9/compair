# Compare engineering files

Open [Compare files](https://compair-cad.vercel.app/studio/?files=1) and choose the old and new revisions. Check the units on each side. Select a change to frame it, then wipe between revisions. The browser reads files locally. Export the report as Markdown or JSON. **Share** also gives a view link for teammates who have the same files. That link holds no file names and no geometry, only a fingerprint of each file (SHA-256), the units, the surface threshold, the CAD precision, the view and an issue that you linked. Whoever has it can check whether a file they already own is the same one.

This guide describes `main`. The [workflow in the README](../README.md) pins an older commit, which reads STEP, IGES, BREP, STL, OBJ, 3MF, GLB, glTF, DAE, URDF, Xacro and DXF.

## Choose the comparison

**Beta** types are still being tested, often because the format is closed or hard to read. Check important results from them another way.

| Input | What reviewers see | Boundaries |
| --- | --- | --- |
| STEP or STP | Assembly, placement, shape and quantity changes | The GitHub Action uses the exact STEP pipeline for STEP pairs. Browser comparisons use meshes. |
| IGES, IGS or Open CASCADE BREP | Tessellated parts and surfaces | Names and hierarchy depend on the exporter. BREP defaults to millimeters. A file that holds less than it announces is refused. |
| FreeCAD FCStd | Parts, folders, links and placements | The file is read as it was last saved. Objects that are hidden in both files are left out. One that only one file hides is still compared. Sketches, planes and construction steps are not parts. A file that a script saved without a view shows every finished object. Colors, mesh objects, link arrays and parts in other FreeCAD files are not compared. |
| STL, OBJ or PLY | Surface changes across two revisions or different formats | Check units and coordinate axes. Comparing an assembly to one STL or PLY combines the surfaces and drops the parts list. An ASCII STL is read with all its bodies, or refused when it is cut off or a facet cannot be read. Both can be in UTF-8, or in UTF-16 with its mark at the start. Loose lines, points and curves in an OBJ are not measured: the report counts them and says when they differ. Here and for other geometry that is not measured, places within 0.001 mm, or a little more far from the origin, count as equal. OBJ free-form surfaces are refused. A PLY needs faces: point clouds and triangle strips are refused, and colors are not compared. |
| 3MF | Build items, nested components, transforms and units | Projects from Bambu Studio, OrcaSlicer and PrusaSlicer open too. All plates are compared together, each part where it stands. Build items disabled for printing are counted separately and excluded from the view and printed quantities. In such projects, negative parts, modifiers and volumes for supports are no bodies. They are left out of the view and the list of changes, and the report says how many there are and how many differ. Slicer settings are not compared. Beam lattices are not measured: the report counts their elements and says when they differ. A file that needs another extension than the one for models in several files is refused. |
| GLB, glTF or COLLADA DAE | Static meshes and node transforms | A DAE with a Z up axis keeps the coordinates that it is written in beside a file that is written Z-up too: STL, 3MF, 3DM, IFC, STEP, IGES, BREP, FreeCAD or another such DAE. Beside any other file it is stood upright, with Y up as in glTF. Each glTF node with a mesh is one part, whatever its materials. Lines and points are not measured: the report counts them and says when they differ. For a multi-scene glTF or GLB, only the default scene is compared and the report marks coverage as partial. Embed buffers. A model with bones or animations is compared at rest, where its nodes stand in the file, and the report says so. More than four bones for one corner are refused. Textures and materials of a glTF are left out of the comparison of shapes, and the result says on how many parts they differ or could not be compared. An image in a separate file is not opened. Quantized and meshopt files are read, up to 100 MB when unpacked. Draco files are refused. For glTF 2.0 and GLB, triangle meshes with morph targets are compared at their stored initial pose, also with bones and with sparse accessors. Node weights override mesh weights; alternative poses, inactive target shapes and morph animations are not evaluated. Only positions are compared, so normal and tangent targets move nothing. Color targets and other primitive modes are refused in a mesh with morph targets, and so are sparse accessors over interleaved data in any glTF. DAE morph targets are refused. A glTF with an extension that can change the shape, place or visibility of parts is refused, also when the extension is optional, and so is one with an unknown extension. A DAE needs triangles or polylists. When it has textures, its colors and textures are not compared, and the report says so. Strips, fans and `polygons` elements with more than one polygon are refused. |
| Rhino 3DM (Beta) | Objects, layers, block instances, shape, placement and display colors | Surfaces, solids and extrusions are compared by the meshes that Rhino saved with them. See [Rhino files](#rhino-files). |
| IFC (Beta) | Objects of a building model with their storey, type, shape, placement, display color and properties | The route for Revit, ArchiCAD and other building programs. See [IFC files](#ifc-files). |
| URDF or expanded Xacro | Changes to links, joints, limits, axes, mass, inertia, visual and collision declarations | External mesh paths and scales are compared. Use a separate mesh comparison for their contents. Default values and the order of visual and collision elements do not count as changes, and neither does rounding: lengths and angles that differ by up to 0.0000005 m or rad are equal, and other numbers, such as masses and mesh scales, by up to a billionth of their value. A joint with a new name between the same two links is listed as renamed. |
| Gazebo SDF | The same as for URDF, and poses, frames, nested models and the second axis of a joint | SDFormat 1.3 to 1.12, with one model or one world. A pose is compared in the frame that it is written in, so only the element that was edited is listed. The same pose in another frame, in degrees or as a quaternion is no change, up to 0.000001. Expand includes first, for example with `gz sdf -p`. A template, a DOCTYPE or a pose that cannot be worked out is refused. Materials, sensors, plugins, lights, contact, physics and world settings are counted, and the report says when they differ. Compare an SDF only with an SDF. |
| MuJoCo MJCF (.xml) | Bodies, joints, limits, axes, mass, inertia, geoms, sites, and the paths and scales of meshes | Values from default classes are worked out first, so moving a value into a class is no change. The same pose as another kind of angle, as a quaternion or as two end points is no change, up to 0.000002. A geom that collides with nothing is listed as visual, a colliding one in a group from 3 as collision, and any other as geom. Without names, bodies and joints are paired by what they hold and by their order. Planes, meshes and height fields are compared, but not drawn. Actuators, sensors, tendons, contact, colors, cameras, lights, flexible, composite and replicated bodies, plugins and all settings are counted, and the report says when they differ. Expand includes first. A template, a DOCTYPE, global coordinates or a scaled frame is refused, and so is an XML file that is neither a MuJoCo model nor a URDF. Compare a MuJoCo model only with a MuJoCo model. |
| ASCII DXF | Layer, coordinates, thickness and sizes for lines, circles, arcs, ellipses, splines and lightweight polylines | Model space only. Texts, dimensions, leaders, filled areas, images and construction lines are left out and counted. Blocks are compared by the geometry that they place. Other entities, including viewports in model space or a block, are refused. |
| AutoCAD DWG (Beta) | The same as DXF | Saved in the format of AutoCAD R13, R14, 2000, 2004, 2007, 2010, 2013 or 2018, up to 20 MB. 3D solids are refused. See [AutoCAD DWG](#autocad-dwg). |
| SVG | Layer, color, coordinates and sizes of paths, rectangles, circles, ellipses, lines, polylines and polygons | For laser cutting. Transforms, `viewBox`, `use` and `symbol` are applied. Texts and images are left out and counted. Clips, masks and filters are not applied, only counted. |
| LightBurn LBRN2 or LBRN (Beta) | Cut layer, coordinates and sizes of rectangles, ellipses, paths and groups | Cut settings such as speed and power are not compared. Texts, images and polygons are left out and counted. |
| Gerber RS-274X, X2 and X3 | Place, shape and size of pads, tracks and areas in one layer of a circuit board | Apertures, macros, arcs, areas, step and repeat, block apertures and polarity are read. Names of nets and parts are not compared. |
| Excellon DRL or XLN | Place and diameter of holes, and the ends and width of slots | The file has to say its unit, and where the decimal point is. Tool numbers, speeds and plating are not compared. |
| KiCad board (`.kicad_pcb`) | Footprints with reference, value, library, place, turn and side, their pads and graphics, tracks, vias, zones, graphics, texts, the board outline and board settings | KiCad 5 and later. Copper fills, teardrops, dimensions, groups, tables, pictures, embedded files, net classes, plot settings, hidden texts and schematic links are left out and counted. See [KiCad boards](#kicad-boards). |
| KiCad schematic (`.kicad_sch`) | Symbols with reference, value, footprint and other fields, place, turn and unit, library symbols, labels, sheets and their pins, wires, buses, junctions, graphics and texts, and which pins are connected on the sheet | KiCad 6 and later. One sheet at a time: other sheets are listed by name and file, and not opened. Pictures, tables, groups, rule areas and embedded files are left out and counted. See [KiCad schematics](#kicad-schematics). |
| Eagle board (`.brd`) | Parts with value, package, place, turn, side and attributes, their pads and graphics, tracks, vias, polygons, graphics, texts, the board outline, net classes and design rules | Eagle 6 and later, and Fusion. Airwires, dimensions, unused packages, approved errors, autorouter and view settings are left out and counted. See [Eagle boards and schematics](#eagle-boards-and-schematics). |
| Eagle schematic (`.sch`) | Symbols with value, device, package, attributes, place and turn, library symbols, labels, modules, wires, buses, junctions, graphics and texts on all sheets, and which pins are on each net | Eagle 6 and later, and Fusion. Dimensions, library packages, unused devices, approved errors and view settings are left out and counted. See [Eagle boards and schematics](#eagle-boards-and-schematics). |
| GDSII (`.gds`, `.gdsii`, `.gds2`) | Shapes, paths, texts and placed cells, for each cell and layer | Attributes, element flags, node records, library settings and dates are not compared. OASIS and packed files are refused. See [Chip layouts](#chip-layouts). |

Compare two files from the same family. A STEP plate and an STL print can be compared directly. Drawings pair with drawings, boards with boards, schematics with schematics, chip layouts with chip layouts and robots with robots. Boards and schematics must come from the same program. Gerber files pair only with Gerber files, drill files with drill files, SDF with SDF, and MuJoCo with MuJoCo. Local 3D comparisons allow up to 5,000 parts and four million triangles per revision. The browser checks both limits after import. The nodes of a DAE or glTF, with all copies, and the groups of an OBJ are counted before that, and more than 50,000 are refused. Public GitHub previews and ordinary local files are limited to 100 MB each. A local binary STL can reach 200,000,084 bytes (four million 50-byte triangles plus the header). The models in a 3MF must also fit within 200 MB after decompression.

These are upper bounds. Browser memory, tessellation and model structure can limit a comparison first. For a large assembly, export the same affected subassembly from both revisions with the same origin and units. Keep full-resolution CAD for verification. The browser uses an activity-aware watchdog with an idle timeout of 120 seconds for CAD inputs (60 seconds for non-CAD inputs), reset by worker stage progress and heartbeats, bounded by a finite ceiling (`max(120 s + 6 s/MB for CAD, 360 s)` for CAD and `120 s` for non-CAD). The CAD kernel can use 2 GB of memory in the browser.

For CAD inputs (`.step`, `.stp`, `.iges`, `.igs`, `.brep`, `.fcstd`), the browser offers optional tessellation precision modes: `auto` (default in Studio, also for pull requests), `ultra` (`0.01 mm`), `high` (`0.02 mm`), `standard` (`0.1 mm`, default of `review.mjs` and the Action), and `coarse` (`0.25 mm`). When `auto` is selected, the tier scales down conservatively with face count, curved-surface count, file size, and memory headroom: up to 16,000 faces and 60 MB it stays at `standard` or finer while there is memory for it.

3D model reports include `error_bounds` separating coordinate storage roundoff (`sourcePrecisionMm`, half-ULP of stored coordinates — not native CAD authoring tolerance), `numericalErrorMm`, `significanceThresholdMm`, `scaleBracket`, and when CAD deflection is known on both sides, `tessellationDeflectionMm` (plus `precisionTier` when all parts agree at that tier).

For STEP pairs where both revisions are safely splittable and at least one crosses the part-level assembly crossover (`>= 10` unique definitions, `>= 100 KB`, `>= 130` instanced faces, max definition share `<= 70%`), the browser deduplicates identical definitions and tessellates them across a shared-WASM worker pool in descending cost order (LPT). Each dispatched definition clones its slice (`stepBytes.slice()`) once before transferring the copy zero-copy to the pool worker so Pass-2 refinement can re-tessellate flagged definitions while leaving raw revision bytes intact for fallback. Pass-1 pool tessellation errors fall back symmetrically to the unsplit reader (damaged files are checked upfront via `damagedStep` before planning). When Pass 1 ran at `standard` or `coarse` and flags `cad_threshold_unverified` or `geometry_inconclusive` parts, an optional Pass-2 step selectively refines only matched flagged definition pairs (capped at 20 per revision). Reshaped parts are read again too, until twice the deflection is within the threshold, because coarser triangles would mark places that did not change; if Pass 2 fails or hits time/memory limits, Pass-1 results are preserved with a note. Whenever browser meshes cannot verify a CAD difference, select a tighter precision tier if memory allows or run `compair diff` / the GitHub Action for exact STEP verification.

A STEP file that is cut off, or in which something is missing that belongs to a shape or to the assembly, is refused when the text of the file shows it. The CAD kernel would leave out parts of it, and they would seem to be removed. When only other data is missing, such as a color, the files are compared and the report says that one is damaged. Parts of an assembly that are STEP files of their own are not opened, and the report says so. Export the assembly as one file to compare them.

A DAE, glTF or GLB file that holds less than it announces is refused too, and so is an OBJ file that ends within a line. Zero bytes in the text of a DAE, OBJ, 3MF, URDF, SDF or MuJoCo file are damage as well, and so is a long run of them in a DXF, KiCad, Gerber, drill, STL or GDSII file. In a GLB or PLY file many corners can lie at zero, so a run of zero bytes is refused only when the rest of the file shows that something was lost. A STEP, IGES, BREP or OBJ file that is something else, such as the error page of a website, is refused as such. A STEP, IGES, BREP, OBJ, DAE or glTF file without a shape says so, and so does one that holds only lines or points. A STEP file in XML, a compressed IGES file and a binary BREP file are sound, but cannot be read. An OBJ file does not say how much it holds. When it ends with corners that no face uses, the report says that it may be cut off. A cut between two faces cannot be seen.

## Read the evidence

Orange patches mark sampled surface differences. Select the record to see the largest sampled distance in millimeters. Wipe to inspect the other side. The default threshold is 0.15 mm. Separate shape checks compare volume, area and moments. A part can therefore be flagged as reshaped without a localized patch. A small move beside an edit is not listed, and the distance is then measured from where the part was. A smaller difference is not listed, but the result says how large it is, also beside other changes. Very small ones are left out as rounding: up to a hundred-thousandth of the distance from the origin to the far end of the model, which is 0.001 mm at 100 mm, 0.01 mm at 1 m and 0.1 mm at 10 m. A threshold of 0.001 mm, the smallest one, shows where a difference of a flat face is. For a curved face or an unverified native CAD gap, the result says that whether the source exceeds the threshold is unverified (`cad_threshold_unverified`) and marks coverage as `inconclusive`. Use the threshold to screen for changes. Manufacturing tolerances require separate verification.

The distance of a part that moved is the distance of its centre of mass, not of the origin of its coordinate system. When the part also turned, some of its points moved further.

Sampling in both directions helps find moved holes and missing features. Triangles that both files have in the same place are not sampled. On all others, the points are about 1 mm apart. In our tests at the default threshold, every hole of 2.5 mm or more in a plate was found or came with the sentence below. A few holes of 2 mm in long, narrow sheets were missed without it (5 of 240). When the parts have more than about 0.7 m² of surface together, the points can be further apart. The report then says how large a hole could be missed, such as "On surfaces this large, a hole of up to 5 mm could be missed." Export only the parts that you changed to look closer. Sampling can miss tiny edits and confuse rotations with shape changes. A peak distance describes the surfaces at sampled points. It does not measure the exact displacement of a feature. A volume is only compared and shown when both meshes are closed.

Many programs write loose surfaces to an IGES file and no solids. The groups in the file then say which surfaces are one part. In a file without groups, surfaces that meet at their corners are one part, so two parts that touch corner to corner read as one. Surfaces that do not meet are not sorted, and the result says so. When the two files sort the same surfaces into other parts, those parts are compared as one.

A mesh cuts a curve into flat facets. An export with other settings has other facets, which changes the volume and area of a round part without an edit. When the surfaces stay within the threshold and the corners of both meshes fit one curve, the result says how far they differ, and that this can be a small edit or another export of the same shape. The two cannot be told apart there. The browser makes the triangles of STEP, IGES and BREP files itself, so this can also follow an export that writes the same surface in another way. When a corner does not fit, the part is listed with its distance, even below the threshold. Coarse facets can be further apart than the threshold. The part is then listed as "Shape inconclusive", because a small edit could hide between them. Export both revisions with the same settings to be sure. Flat sides that meet at the same angle in both files, such as a bevel, are no facets, and a change there is listed as reshaped.

A part with other colors is listed in STEP, IGES, DAE, 3DM and IFC, with the colors by their share of the surface. When a face has the color that another one had, that is listed too, also for a part that moved. Of a part that turned, only the share of each color is compared, and of a reshaped part nothing more. The Report tab says on how many parts that is so, also when a model is too large to search all of its faces. A face that moved together with its color is no change of color. In 3MF and OBJ, colors are not compared. A report without changes says so when the two files write them in another way.

A hint says when two files are probably not two versions of one part. One file is 10, 25.4 or 1,000 times as large, or two units apart in another way: check the units. On the site, a link then compares again in the unit that fits. Two single parts share almost no surface: check that you chose the right files. When a whole model of several parts only grew or shrank by the same amount in every direction, the hint says by how much. The changes are listed all the same.

The browser makes the triangles of a STEP file itself, and across a thread they can be off by half a millimetre. When both files are STEP, it therefore looks up the exact faces of a part in both files before it lists the part as reshaped. The part is unchanged only when every face has the same kind and the same numbers, within 0.001 mm for points, and the same edges and corners. If a part cannot be found for certain, for example one that is only round, the triangles decide as in other formats. For STEP, IGES and BREP comparisons (and mixed CAD + mesh pairs), a gap not listed as a change is only treated as verified below the threshold when both sides are native CAD with only flat facets and the flat-face gap accounts for the full measured gap; otherwise it is reported as `cad_threshold_unverified` with `inconclusive` coverage.

From the same faces, the row of a reshaped STEP part names its round holes: `hole 7.25 → 7.55 mm`, `new 8 mm hole`, `3 holes of 3.3 mm moved 0.9 mm`. A hole is a round wall that goes at least 240° around its axis, with nothing on the axis, so a rounded edge or the end of a slot is none. The triangles have to show it too. It ends with `and other changes` unless every other face of the part has the same surface and the same outline in both files. When this is not certain, the row says how far the surfaces are apart, as for other formats.

## Drawings

Entities with equal geometry match first, whatever their handle, order, direction, start corner or angle notation. Coordinates that differ by 0.0001 mm or less count as equal. Layer names that differ only in capitals are the same layer, as in AutoCAD. Handles then explain edits where the unchanged entities around them kept theirs. The rest match only when they share a type and layer, are clearly nearest to each other and moved by no more than their own size. Anything else is listed as removed and added, so keep handles stable to see a long move as one change.

When a drawing moved as a whole, was turned by a right angle or was mirrored, this is said once. Edits are then measured apart from it, and the old places in the list are those after that move. It is only said when it is certain: at least ten entities and half of the drawing are found again after the move, with everything at its edge, and nothing stayed where it was. Otherwise the changes are listed one by one. Holes that moved together in a plate, or with a plate that became longer, are such changes. Texts move with the drawing. When it was turned or mirrored, the places of texts and the shapes of filled areas are not compared, and the report says so.

An arc that joins two straight edges smoothly is read as a rounded corner. The corner is listed where the edges would meet, with its radius, so a new radius is one change. Any other arc in an outline is listed after the point where it starts, with its radius and angle. A positive angle runs counterclockwise. Line widths are not compared.

An outline with several edits is one change, such as "28 corners: 4 corners moved, up to 10 mm". Its corners are matched along the line, whatever its first corner or direction, and the details list each one with its radius or the arc after it. The numbers of the points are those of the old file. An outline of which nothing stayed in place is listed with its size, or with the number of its corners.

An old-style polyline (POLYLINE) is read as the outline that it draws. One in 3D, with a width or with a fitted curve is refused. Circles, arcs, outlines and blocks that a program mirrored to the back of the sheet are compared where one sees them. Flat entities with a DXF thickness (group code 39) are compared as flat, and changes to the thickness are reported using the raw DXF value. A drawing that lies at one height as a whole is compared as flat, and the report says when the height differs. Shapes at several heights, in any other direction, or a thickness on a block insertion are refused.

A spline is one change, however many control points it has. The report says how far it moved as a whole, or about how far the new curve lies from the old one, which can be up to 5% too little. A curve that is only written with other control points is listed as the same curve. Where a file has fit points and no control points, the preview and the distances are approximate.

An ellipse is listed with its center, its size, such as "10 × 6 → 12 × 6", the direction of its first axis and, when it is not closed, its arc. The first axis is the longer one in the old file, and it stays the first when only the other one grows. The angles of an arc are those of the DXF format, which counts them on the circle that the ellipse is a stretched copy of.

A block is replaced by the geometry that it places, moved, turned, mirrored, scaled and repeated, also when it is inside another block. A block that moved, turned, came or went is one change, such as "PORT 32, place 50, 30 → 60, 30", where 32 is the handle of the placed block. An edit of its definition is one change too, which says in how many places the block is used and names up to three entities of each kind of edit. The JSON report lists every entity under `evidence.entities`, and the drawing marks each one. A policy such as `fail-on: removed` looks at those too, so it sees a hole that was deleted from a block. A block that only shares its name with an old one is listed as removed and added. Entities on layer 0 of a block are on the layer that the block is placed on. The circles and arcs of a block that is stretched in one direction are compared as the ellipses that they become. Polylines with arcs are refused there. Blocks from another file are refused.

Texts, dimensions, tolerances, leaders, filled areas (hatches and solids), images, masked areas (wipeouts), construction lines, points and block attributes are left out of the preview and of the list of changes. They are compared as they are written, without handles and in any order, a dimension or leader together with its style, and an image with the name of its file, but not with the picture in it. Hidden shapes, such as those of the other states of a dynamic block, are only counted. Their lengths are compared in millimeters, to 0.0001 mm, so the same drawing in inches and in millimeters matches. The report says how many were left out and how many differ, such as "Left out: 1 dimension, 3 texts. 1 text differs." It does not say what is different. Some differences still read as the same: the text in the stored picture of a dimension (a block such as `*D1`), and the font of a text style. An exporter that writes the same text in another way makes it differ. A drawing with nothing else is refused. A polyline with a single corner draws nothing. It is left out and counted too.

Viewports in a paper layout, tables and the shapes of a paper layout, such as its frame, are not compared at all. The report counts them, such as "Not compared: 3 layout shapes, 1 viewport." Texts and block attributes of the layout are compared as they are written, so a new revision letter in the title block is noticed. This holds for every layout, also one that was not open when the file was saved. The first viewport with number 1 in a layout is the sheet itself and is not counted. 3D faces and other shapes that change what the drawing shows are refused, so that a report without changes never hides one.

Drawings can be in millimeters, centimeters, decimeters, meters, inches, mils, feet, yards or micrometers. The list is in millimeters, so a slot that moved by 10 micrometers moved by 0.01 mm. One in nanometers or another unit is refused with its name, because the smallest difference that is listed is 0.0001 mm.

Letters are read as UTF-8, or else in the code page that the drawing names. Heights of up to 0.001 mm count as flat.

A program that writes fewer decimals moves every corner by up to half of the last one. When rounding the longer numbers gives exactly the shorter ones, this is said in one sentence with the number of shapes and the largest distance, and these shapes are not listed. A rounded angle or bulge can take a long arc much further. So a shape with any point more than 0.005 mm away stays in the list. Every other number is an edit and is listed. This holds for three or more decimals of a millimeter, or four of an inch, and when at least eight different numbers were rounded. In a drawing in micrometers the limits are a thousandth, so there a rounding that moves a shape by more than 0.0001 mm is listed. When the new file has more decimals, at least half of the drawing has to differ in this way, and not as if it was moved, turned or stretched. Otherwise the shapes are listed one by one. Numbers that were cut off instead of rounded are listed too.

### AutoCAD DWG

The DWG format has no public specification. A library, [dwgdxf](https://github.com/ducflair/dwgdxf), turns the file into DXF on your device, and the drawing is then compared as described above. Units, blocks, texts, layouts and limits are the same. The library is loaded only for a DWG.

AutoCAD 2018 and later save in the 2018 format, which is read, and so are the formats of R13 to 2013. Older drawings, such as R12, are refused. Save them in a newer format.

The formats of R13 and R14 cannot hold the unit of a drawing. When only one of the two files is that old, it is read in the unit that the other file states, or in the one that you chose when that is not millimeters, and the report says which. R13 cannot hold a hatch either. AutoCAD saves one as a block of lines there, which is listed beside a newer file, with a remark.

A DWG can be compared with a DXF, or with a DWG of another version. Each writes texts, dimensions and filled areas in its own way, so these are then only counted, not compared.

These are refused with a message, not left out:

- 3D solids. Export them as STEP. Regions, meshes, blocks from another file and objects of other programs are refused as in a DXF.
- A drawing that can hold objects of AutoCAD Architecture or Civil 3D, because the library can leave them out without saying so.
- A file with a password, or in which the library finds a part that it cannot read.
- A spline that is stored as points with a fit tolerance, as a closed loop without tangents, or with tangents of another length than 1, and a ring with uneven knots. The library draws these in another way than AutoCAD. A DXF from AutoCAD has their exact course.

Damage inside a DWG of AutoCAD 2000 or older is not always noticed, because those formats have fewer checksums.

To have the Action run on pull requests that only change a DWG, add `- "**/*.[dD][wW][gG]"` to the `paths` of the workflow.

### Laser cutting files

SVG and LightBurn files are compared like other drawings. Equal outlines match, whatever commands, first corner or direction they are written with. Each outline of a path is a shape of its own. One made only of lines and circular arcs is listed by its corners, and one with a Bézier curve or a part of an ellipse as a curve. A circle that is drawn with Bézier curves is only nearly round, so it is a curve as well. Line widths, dashes, opacity and fill rules are not compared.

An SVG is measured in the unit that its page has: mm, cm, in, pt or pc. An SVG without one is read at 96 units per inch, or at 72 when the file says that it comes from Illustrator. The report says which, so check the size. Places are counted from the lower left corner of the page. When both files are SVGs, that is the page of the old one, so more room below the drawing moves nothing. Shapes outside the page or the frame of a symbol are compared too.

An SVG shape is sorted by the color of its line, and by its fill when it has one. The name of an Inkscape layer comes before the color, such as `Cut (#ff0000)`. Style sheets are read when they only name elements, classes and IDs. Other rules with colors are counted. A file that moves, sizes or hides shapes with such rules is refused, and so is one with an SVG element that is not supported, with XML entities, or with shapes from another file. Shapes that are hidden or have neither a line nor a fill are counted. Scripts do not run, and animations are not played. A text is compared by its words and its place, and an image by its source, place and size.

The LightBurn format has no public specification. The comparison follows public descriptions of it. It refuses a curve, a corner radius or a type of shape that it cannot read exactly, and compares texts, images and polygons as they are written, without showing them. Hidden layers and layers without output are compared too. The report says when cut settings are not written the same in both files, but not what is different. Tabs, power scale and cut order are not compared.

An SVG, a LightBurn project and a DXF can be compared with each other. Layers and colors are then left out, and texts are only counted. Where one file has an outline and the other has single lines and arcs, they are compared line by line, in drawings of up to 15,000 lines. Both files need the same origin.

### Circuit boards

Compare one layer with the same layer of another revision, and a drill file with a drill file. The report says when the two files name different layers. Shapes match by geometry, then by the pin that the file names, such as `U1.4`, then by position. So the order of the file and the numbers of its apertures do not count. A pad or hole without a pin that moved by more than its size, or by more than 1 mm when it is smaller, is listed as removed and added.

What the file draws is compared, not only what it looks like. A track below a filled area is listed when it changes, although the layer looks the same. A new version of a layout program can draw the same pad in another way, and that is listed too. The report says when a file draws and erases in another order.

A layer that moved, turned or was mirrored as a whole is listed once. When two files have another unit or number of decimals, a difference that their last digits explain is not listed. The report counts those of more than 0.0001 mm.

Pads and tracks are shown with their real size, areas by their outline, and what a file erases by its center line or outline. A pad with a hole or gaps is shown without them.

Refused are Gerber files without a number format or without an end, files with incremental coordinates, moiré apertures, negative images, and drill files with repeated blocks or an offset. Files of the old format RS-274D cannot be read.

A drawing is shown from straight above. Drag or use the arrow keys to move it, and scroll to zoom to the pointer. Lines keep their width at every zoom.

A drawing can have up to 15,000 shapes, with up to 325,000 preview points. A circle takes 65 of them. The blocks of a DXF can hold 50,000 entities and 325,000 corners of old-style polylines, also those that it does not use. A drawing that defines a block twice, or after its use, is refused.

## KiCad boards

Choose two `.kicad_pcb` files that KiCad 5 or later saved. Older boards are refused. Save them once in a newer KiCad. Places are in millimeters as in the file, and differences up to 0.00001 mm do not count.

Footprints are matched by their id, then by reference. One that moved or turned is one change, such as "C12: Moved 2 mm", whatever number of pads it has. Value, reference, side, footprint name and other properties are listed one by one. The same edit of many footprints is one row, such as "C9, C17, C18 and 54 more". When a footprint was replaced by another one, the differences between their pads and graphics are under `evidence.entities` of the JSON report.

Tracks and vias are matched by place, layer and net. They are listed in groups, such as "3 tracks on F.Cu, GND: Added". A track that was moved or cut is listed as removed and added. A new width is a changed property. A net with another name and the same pads, tracks and zones is one change, and nets that KiCad named itself, such as `Net-(R1-Pad2)`, share one row. Shapes on `Edge.Cuts` are one row with the size of the board.

Saving a file again in another order, with other ids or other net numbers is no change. When the files come from different KiCad versions, settings that only one of them states are not listed. The report counts them. Fields and texts that a new version writes in another way can still be listed.

Copper fills, teardrops, dimensions, groups, tables, text boxes, pictures, embedded files, net classes, plot settings, hidden texts and links to the schematic are left out. The report says how many there are and how many differ. Copper fills usually differ after any edit, because KiCad computes them again. The outline and settings of each zone are compared.

When the whole board moved on the sheet, this is said once, and edits are measured apart from it. The view shows tracks as lines of one width and texts as small crosses.

## KiCad schematics

Choose two `.kicad_sch` files that KiCad 6 or later saved. Older schematics, `.sch` files among them, are refused. Save them once in a newer KiCad. Each sheet is a file of its own, so compare the sheets one by one. Other sheets on it are listed by name and file, and not opened.

Symbols are matched by their id, then by reference. Reference, value, footprint, other fields, unit and flags such as "do not populate" are listed one by one. What moved by the same distance in the same direction is one row, such as "R1, C3, U2 and 4 more: Moved 12.7 mm". A change in a library symbol is one row for all its uses, and so is the place of texts.

Connections are worked out from wires, junctions, pins, labels and power symbols on this sheet. When a pin is joined with other pins than before, or its net got another name, the row names both nets, such as "R2 pin 1 · connection: VCC → GND". Moving a symbol with its wires changes no connection. A net without a label is named after one of its pins. Connections that lead through other sheets or through the members of a bus are not followed.

A wire that was split or joined at the same place is no change. Neither is saving a file again in another order or with other ids. When the files come from different KiCad versions, settings that only one of them states are counted and not listed. Fields that a person adds and "do not populate" are listed in any version.

Pictures, tables, groups, rule areas, embedded files and unused library symbols are left out. The report says how many there are and how many differ. The numbers of pages and power symbols are mentioned when they differ. The view shows labels and texts as lines.

## Eagle boards and schematics

Choose two `.brd` or two `.sch` files that Eagle 6 or later, or Fusion, saved. Older ones are binary and are refused. So are the `.brd` and `.sch` files of old KiCad versions and of other programs. Places are in millimeters as in the file, with y upward.

They are compared like those of KiCad, with these differences:

- Eagle has no ids. Parts are matched by name, then by place. So a part with another name is one change only where it stayed in place.
- The file says which pads and pins are on each net, and that is what is compared. A net with another name and the same pins is one change. Names that Eagle gives, such as `N$12`, are not listed in a schematic. On a board they share one row.
- A schematic file has all its sheets. They are matched by what is on them and shown below each other. The sheet is part of the row, such as "3 wires on sheet 2, GND: Added".
- Modules are compared with the sheets inside them. Their parts and nets have the name of the module in front.
- Symbols of a supply, such as GND, are matched by value and place, and their numbers are only counted.
- A value that the file leaves out is the one that Eagle documents. So files from different versions compare like those from one. Design rules that only one of two versions has are counted and not listed.

Airwires, dimensions, probes, groups, unused packages, links to managed libraries and to Fusion, approved errors, autorouter settings and view settings, such as the grid and the colors of layers, are left out. In a schematic, packages and devices of its libraries are left out as well. The report says how many there are and how many differ. Pads whose size follows the design rules are drawn with the size for the top layer.

## Chip layouts

Choose two GDSII files. Cells are matched by name, then by contents, so a renamed cell is one change. A cell that changed is listed once, however often it is placed.

For each cell and layer, the list says which shapes and texts were added, removed or moved, which got another outline and which went to another layer. Placed cells can be added, removed, moved, turned, mirrored, resized or replaced by another cell. A layer is written with its datatype, as 68/20. Places and sizes are in micrometers.

These are no changes:

- another order of cells or elements
- another first point, direction or needless points of an outline
- an array of cells written as single placements
- another database unit, when every size stays the same
- an area that is cut into other shapes, or a straight path written as a polygon

The area is compared per cell and layer. It is exact for shapes with edges at 0, 45 and 90 degrees. Where edges at other angles cross, parts thinner than a millionth of the grid unit do not count. When shapes overlap so often that this takes too long, the report marks them as not decided. Paths with round ends or slanted lines, and box elements, are compared by their points and width.

Attributes, element flags, node records, the library name and settings, and the user unit are left out. The report counts them and says how many differ. Dates are ignored, and so is the cell in which KLayout keeps its own settings, apart from counting them.

The view shows outlines from above, with a switch for each layer. Texts are small crosses. When a layout has too many lines, cells inside other cells are shown as outlines. Everything is still compared. A cell that no other cell places stands beside the others.

A layout can have 4 million elements and cells nested 200 deep. A file that defines a cell twice or places a cell inside itself is refused, and so are two files whose database units have no common grid. Save an OASIS file (`.oas`) as GDSII first, and unpack a `.gds.gz`.

## Robotics

Open [Compare files](https://compair-cad.vercel.app/studio/?files=1) and choose two robot descriptions, such as [arm-v1.urdf](../site/public/examples/arm-v1.urdf) and [arm-v2.urdf](../site/public/examples/arm-v2.urdf). Select a mass or a joint limit to inspect its old and new values. The preview shows zero joint angles. It draws primitives, markers and connectors. External geometry appears schematically. Simulation plugins and materials are excluded. Plugins, transmissions, sensors and other elements that are not compared are counted, and the report says when they differ between the files.

Expand macros in a trusted ROS workspace before review. Xacro, includes and expressions from a pull request are never executed. Do the same with the includes of an SDF or a MuJoCo model. The `compile` tool comes with MuJoCo.

```sh
xacro robot.urdf.xacro > robot.urdf
gz sdf -p model.sdf > expanded.sdf
compile scene.xml expanded.xml
```

For repositories that store both files, scope the Action to the generated URDF and the mesh paths. A file with raw macros is listed as not compared. Of the XML files, the Action only takes MuJoCo models.

## Rhino files

A 3DM file is read with openNURBS, the library of the makers of Rhino. It can read surfaces but makes no triangles for them, so Compair uses the meshes that Rhino saved in the file.

- **Same surface, other mesh.** When the surface data of an object is equal in both files, it is no change, even if it was meshed with other settings or only one file has the mesh. When the data differ and the meshes show no change above the threshold, the report says so.
- **No saved mesh.** An object with surfaces but without a mesh cannot be drawn. The report counts such objects and says whether they differ. The files are refused when nothing can be drawn, or when nobody can tell which object in the other file is the same one. Shade the view in Rhino and save without **Save Small**, or export a STEP file.
- **Objects.** They are matched by the id that Rhino keeps. With new ids, name, place and shape decide. A SubD is measured on its smooth surface. Block instances are placed with all nested blocks.
- **Hidden objects.** What both files hide, by itself or by its layer, is left out and counted. An object that only one file hides is still compared. With new ids, it has to be at the same place and on the same layer for that.
- **Counted only.** Curves, points, annotations, hatches, lights, clipping planes and objects on a layout are counted, and the report says when they differ. So are blocks that are linked to another file: that file is not opened.
- **Units.** Lengths are converted from the unit of the file. A file without a unit is read in millimeters, and the report says so. A custom unit is refused.

Display colors are compared. Materials, textures, user text, views and the history of an object are not. A file that is cut off or damaged is refused, also when openNURBS would only skip the objects that it cannot read. Blocks are counted with all their copies, and more than 50,000 objects are refused. The GitHub Action reads Rhino files in the same way.

## IFC files

Revit, ArchiCAD, Tekla and most other building programs export it. Export both versions with the same settings. IFC2x3, IFC4 and IFC4.3 are read, with openings cut out of walls and slabs.

- **Objects.** They are matched by GlobalId. Without a shared id, name, place and shape decide. The building, the storey and the object that holds it make the path of an object.
- **Curves.** Full circles are drawn with about 30 sides in both files, so an unchanged curve is no change. When one export writes a curve and the other one writes flat faces for it, the shape can be listed as changed.
- **Properties.** Names, IFC types, property sets, quantities and material names are compared. Up to 100 changed values are listed. When there are more, the report gives their number. Numbers that agree to about six digits are equal. When the files use other units, the numbers are not compared, and the report says so.
- **Counted only.** Spaces, grids, annotations, alignments, ports, virtual elements, map references and objects without a shape are counted, and the report says when they differ. So are objects, faces and placements that cannot be read, such as some free-form surfaces and places along an alignment. The coverage is then marked as partial.
- **Refused.** Compressed files and the XML form, drafts of the IFC standard, files that are cut off or lack data of a shape, files where nothing can be drawn, and files with more than 5,000 drawn objects. Export one storey or one discipline then.

Textures, layers, schedules, costs and classifications are not compared. The GitHub Action reads IFC files in the same way.

## Native CAD

For SolidWorks, Fusion or Onshape, export both revisions as STEP from the same configuration, origin and unit system. Keep the exported path stable in Git. Use the original CAD tool to review feature history, mates, parameters or design intent. Compair does not open the source files of these programs or connect to vendor accounts.

## Command line

With Node 24 installed, run from the repository root.

```sh
cd site
npm ci
node scripts/review.mjs public/examples/arm-v1.urdf public/examples/arm-v2.urdf
COMPAIR_BASE_UNIT=in COMPAIR_HEAD_UNIT=mm COMPAIR_THRESHOLD=0.2 node scripts/review.mjs old.stl new.obj
```

This command uses the browser comparison engine. It exits with code 0 when it compared the files, 1 when `FAIL_ON` names a change that it found, 2 when it failed, 65 when a file is sound but outside the formats above, and 66 when it recognizes a file as damaged. Many damaged files, such as STL, DXF and GLB, give 2. Use `compair diff` for exact STEP checks. In GitHub, set the Action inputs `unit` and `surface-threshold` to change the defaults. Supported unit values are `mm`, `cm`, `m` and `in`. The Action reviews files that were modified, renamed or moved. It lists new and deleted files separately, and `fail-on` counts them as `added` and `removed`. Use `fail-on: property_changed` to require review for robot or drawing property edits. Run on a Linux runner with full history and Git LFS enabled.
