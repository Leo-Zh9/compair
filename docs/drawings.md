# Drawings: DXF, DWG, SVG and LightBurn

How drawings are compared, what is counted and what is refused. The [format guide](formats.md) has the other types.

Entities with equal geometry are matched first, whatever their handle, order, direction, start corner or angle notation. Coordinates that differ by 0.0001 mm or less count as equal. Layer names that differ only in capitals are the same layer, as in AutoCAD. Handles then explain edits where the unchanged entities around them kept theirs. The rest match only when they share a type and layer, are clearly nearest to each other and moved by no more than their own size. Anything else is listed as removed and added, so keep handles stable to see a long move as one change.

## A drawing that moved as a whole

When a drawing moved as a whole, was turned by a right angle or was mirrored, this is said once. Edits are then measured apart from it, and the old places in the list are those after that move. It is only said when it is certain: at least ten entities and half of the drawing are found again after the move, with everything at its edge, and nothing stayed where it was. Otherwise the changes are listed one by one. Holes that moved together in a plate, or with a plate that became longer, are such changes. Texts move with the drawing. When it was turned or mirrored, the places of texts and the shapes of filled areas are not compared, and the report says so.

## Corners and outlines

An arc that joins two straight edges smoothly is read as a rounded corner. The corner is listed where the edges would meet, with its radius, so a new radius is one change. Any other arc in an outline is listed after the point where it starts, with its radius and angle. A positive angle runs counterclockwise. Line widths are not compared.

An outline with several edits is one change, such as "28 corners: 4 corners moved, up to 10 mm". Its corners are matched along the line, whatever its first corner or direction, and the details list each one with its radius or the arc after it. The numbers of the points are those of the old file. An outline of which nothing stayed in place is listed with its size, or with the number of its corners.

## Old polylines, thickness and height

An old-style polyline (POLYLINE) is read as the outline that it draws. Where a curve was fitted to it, the curve is read and not the points that it follows. A mesh, or one with a width, is refused. A flat 3DFACE is read as the outline around it. Edges that are hidden in it are drawn as well and listed by their points. Circles, arcs, outlines and blocks that a program mirrored to the back of the sheet are compared where one sees them. Flat entities with a DXF thickness (group code 39) are compared as flat, and changes to the thickness are reported using the raw DXF value. A drawing that lies at one height as a whole is compared as flat, and the report says when the height differs. When one of the two drawings has flat shapes at several heights, each height is compared, and a change is listed as "height (mm)", or with the place of a raised block. The preview shows them from above, so shapes that differ only in height lie on top of each other there. SVG and LightBurn files have no heights, so a drawing that is compared with one of them is compared as flat. Sloped and upright shapes, and a thickness on a block insertion, are refused.

## Splines and ellipses

A spline is one change, however many control points it has. The report says how far it moved as a whole, or about how far the new curve lies from the old one, which can be up to 5% too little. A curve that is only written with other control points is listed as the same curve. Where a file has fit points and no control points, the preview and the distances are approximate.

An ellipse is listed with its center, its size, such as "10 × 6 → 12 × 6", the direction of its first axis and, when it is not closed, its arc. The first axis is the longer one in the old file, and it stays the first when only the other one grows. The angles of an arc are those of the DXF format, which counts them on the circle that the ellipse is a stretched copy of.

## Blocks

A block is replaced by the geometry that it places, moved, turned, mirrored, scaled and repeated, also when it is inside another block. A block that moved, turned, came or went is one change, such as "PORT 32, place 50, 30 → 60, 30", where 32 is the handle of the placed block. An edit of its definition is one change too, which says in how many places the block is used and names up to three entities of each kind of edit. A block around it, which did not change otherwise, is not listed again. The JSON report lists every entity under `evidence.entities`, and the drawing marks each one. A policy such as `fail-on: removed` looks at those too, so it sees a hole that was deleted from a block. A block that only shares its name with an old one is listed as removed and added. Entities on layer 0 of a block are on the layer that the block is placed on. The circles and arcs of a block that is stretched in one direction are compared as the ellipses that they become. Polylines with arcs are refused there. A block from another file (an external reference, or xref) is left out, as that file is not opened. Its file name, layer, place, turn and size are compared and counted like the images below. Blocks from another file are refused.

## Texts, dimensions and other things that are left out

Texts, dimensions, tolerances, leaders, filled areas (hatches and solids), images, masked areas (wipeouts), construction lines, points and block attributes are left out of the preview and of the list of changes. They are compared as they are written, without handles and in any order, a dimension or leader together with its style, and an image with the name of its file, but not with the picture in it. Lengths in them are compared in millimeters, to 0.0001 mm, so the same drawing in inches and in millimeters matches. Hidden shapes, such as those of the other states of a dynamic block, are only counted. So is a polyline with a single corner, which draws nothing. The report says how many were left out and how many differ, such as "Left out: 1 dimension, 3 texts. 1 text differs." It does not say what is different. Some differences still read as the same: the text in the stored picture of a dimension (a block such as `*D1`), and the font of a text style. An exporter that writes the same text in another way makes it differ. A drawing with nothing else is refused.

Viewports in a paper layout, tables and the shapes of a paper layout, such as its frame, are not compared at all. The report counts them, such as "Not compared: 3 layout shapes, 1 viewport." Texts and block attributes of the layout are compared as they are written, so a new revision letter in the title block is noticed. This holds for every layout, also one that was not open when the file was saved. The first viewport with number 1 in a layout is the sheet itself and is not counted. Sloped 3D faces and other shapes that change what the drawing shows are refused, so that a report without changes never hides one.

## Units and rounding

Drawings can be in millimeters, centimeters, decimeters, meters, inches, mils, feet, yards or micrometers. The list is in millimeters, so a slot that moved by 10 micrometers moved by 0.01 mm. One in nanometers or another unit is refused with its name, because the smallest difference that is listed is 0.0001 mm.

Letters are read as UTF-8, or else in the code page that the drawing names. Heights of up to 0.001 mm count as flat.

A program that writes fewer decimals moves every corner by up to half of the last one. When rounding the longer numbers gives exactly the shorter ones, this is said in one sentence with the number of shapes and the largest distance, and these shapes are not listed. A rounded angle or bulge can take a long arc much further. So a shape with any point more than 0.005 mm away stays in the list. Every other number is an edit and is listed. This holds for three or more decimals of a millimeter, or four of an inch, and when at least eight different numbers were rounded. In a drawing in micrometers the limits are a thousandth, so there a rounding that moves a shape by more than 0.0001 mm is listed. When the new file has more decimals, at least half of the drawing has to differ in this way, and not as if it was moved, turned or stretched. Otherwise the shapes are listed one by one. Numbers that were cut off instead of rounded are listed too.

## Limits

A drawing can have up to 15,000 shapes, with up to 325,000 preview points. A circle takes 65 of them. The blocks of a DXF can hold 50,000 entities and 325,000 corners of old-style polylines, also those that it does not use. A drawing that defines a block twice, or after its use, is refused.

A drawing is shown from straight above. Drag or use the arrow keys to move it, and scroll to zoom to the pointer. Lines keep their width at every zoom.

## AutoCAD DWG

The DWG format has no public specification. A library, [dwgdxf](https://github.com/ducflair/dwgdxf), turns the file into DXF on your device, and the drawing is then compared as described above. Units, blocks, texts, layouts and limits are the same. The library is loaded only for a DWG.

AutoCAD 2018 and later save in the 2018 format, which is read, and so are the formats of R13 to 2013. Older drawings, such as R12, are refused. Save them in a newer format.

The formats of R13 and R14 cannot hold the unit of a drawing. When only one of the two files is that old, it is read in the unit that the other file states, or in the one that you chose when that is not millimeters, and the report says which. R13 cannot hold a hatch either. AutoCAD saves one as a block of lines there, which is listed beside a newer file, with a remark.

A DWG can be compared with a DXF, or with a DWG of another version. Each writes texts, dimensions and filled areas in its own way, so what is left out is then only counted, not compared.

These are refused with a message, not left out:

- 3D solids. Export them as STEP. Regions, meshes and objects of other programs are refused as in a DXF.
- A drawing that can hold objects of AutoCAD Architecture or Civil 3D, because the library can leave them out without saying so.
- A file with a password, or in which the library finds a part that it cannot read.
- A spline that only passes near its points, within a fit tolerance, one that ends where it starts and has no direction at both ends, one with two equal points in a row, and a closed ring with a double knot, or with uneven knots and also weights, another degree than 3 or a size below a hundred-millionth of its distance from the origin. On a paper layout such a spline is skipped like the other shapes there. A DXF from AutoCAD has their exact course.

Damage inside a DWG of AutoCAD 2000 or older is not always noticed, because those formats have fewer checksums.

The Action reads DWG on `main`, but not at the commit in the README. With a commit that reads it, add `- "**/*.[dD][wW][gG]"` to the `paths` of the workflow.

## Laser cutting files

SVG and LightBurn files are compared like other drawings. Equal outlines match, whatever commands, first corner or direction they are written with. Each outline of a path is a shape of its own. One made only of lines and circular arcs is listed by its corners, and one with a Bézier curve or a part of an ellipse as a curve. A circle that is drawn with Bézier curves is only nearly round, so it is a curve as well. Line widths, dashes, opacity and fill rules are not compared.

An SVG is measured in the unit that its page has: mm, cm, in, pt or pc. An SVG without one is read at 96 units per inch, or at 72 when the file says that it comes from Illustrator. The report says which, so check the size. Places are counted from the lower left corner of the page. When both files are SVGs, that is the page of the old one, so more room below the drawing moves nothing. Shapes outside the page or the frame of a symbol are compared too.

An SVG shape is sorted by the color of its line, and by its fill when it has one. The name of an Inkscape layer comes before the color, such as `Cut (#ff0000)`. Style sheets are read when they only name elements, classes and IDs. Other rules with colors are counted. A file that moves, sizes or hides shapes with such rules is refused, and so is one with an SVG element that is not supported, with XML entities, or with shapes from another file. Shapes that are hidden or have neither a line nor a fill are counted. Scripts do not run, and animations are not played. A text is compared by its words and its place, and an image by its source, place and size.

The LightBurn format has no public specification. The comparison follows public descriptions of it. It refuses a curve, a corner radius or a type of shape that it cannot read exactly, and compares texts, images and polygons as they are written, without showing them. Hidden layers and layers without output are compared too. The report says when cut settings are not written the same in both files, but not what is different. Tabs, power scale and cut order are not compared.

An SVG, a LightBurn project and a DXF can be compared with each other. Layers and colors are then left out, and texts are only counted. Where one file has an outline and the other has single lines and arcs, they are compared line by line, in drawings of up to 15,000 lines. Both files need the same origin.
