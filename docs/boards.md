# Circuit boards, schematics and chip layouts

How these files are compared, what is counted and what is refused. The [format guide](formats.md) has the other types.

## Gerber and drill files

Compare one layer with the same layer of another revision, and a drill file with a drill file. The report says when the two files name different layers. Shapes match by geometry, then by the pin that the file names, such as `U1.4`, then by position. So the order of the file and the numbers of its apertures do not count. A pad or hole without a pin that moved by more than its size, or by more than 1 mm when it is smaller, is listed as removed and added.

What the file draws is compared, not only what it looks like. A track below a filled area is listed when it changes, although the layer looks the same. A new version of a layout program can draw the same pad in another way, and that is listed too. The report says when a file draws and erases in another order.

Names of nets and parts, and what a pad or track is for, are not compared. Neither are the numbers and speeds of tools. Whether holes are plated is compared when both files say it of every hole.

A layer that moved, turned or was mirrored as a whole is listed once. When two files have another unit or number of decimals, a difference that their last digits explain is not listed. The report counts those of more than 0.0001 mm.

Pads and tracks are shown with their real size, areas by their outline, and what a file erases by its center line or outline. A pad with a hole or gaps is shown without them.

Refused are Gerber files without a number format or without an end, files with incremental coordinates, moiré apertures, negative images, and drill files with repeated blocks or an offset. Files of the old format RS-274D cannot be read.

A drawing can have up to 15,000 shapes, with up to 325,000 preview points. A circle takes 65 of them.

## KiCad boards

Choose two `.kicad_pcb` files that KiCad 4 or later saved. Older boards are refused. Save them once in a newer KiCad. Places are in millimeters as in the file, and differences up to 0.00001 mm do not count.

Footprints are matched by their id, then by reference. One that moved or turned is one change, such as "C12: Moved 2 mm", whatever number of pads it has. Value, reference, side, footprint name and other properties are listed one by one. The same edit of many footprints is one row, such as "C9, C17, C18 and 54 more". When a footprint was replaced by another one, the differences between their pads and graphics are under `evidence.entities` of the JSON report.

Tracks and vias are matched by place, layer and net. They are listed in groups, such as "3 tracks on F.Cu, GND: Added". A track that was moved or cut is listed as removed and added. A new width is a changed property. A net with another name and the same pads, tracks and zones is one change, and nets that KiCad named itself, such as `Net-(R1-Pad2)`, share one row. Shapes on `Edge.Cuts` are one row with the size of the board.

Saving a file again in another order, with other ids or other net numbers is no change. When the files come from different KiCad versions, settings that only one of them states are not listed. The report counts them. Fields and texts that a new version writes in another way can still be listed.

Copper fills, teardrops, dimensions, groups, tables, text boxes, pictures, embedded files, plot settings, hidden texts and links to the schematic are left out. The report says how many there are and how many differ. Copper fills usually differ after any edit, because KiCad computes them again. The outline and settings of each zone are compared.

Net classes are compared between two boards of KiCad 4 or 5: their rules, and which net is in which class. Later versions keep them in the project file (`.kicad_pro`), which is not read.

When the whole board moved on the sheet, this is said once, and edits are measured apart from it. The view shows tracks as lines of one width and texts as small crosses.

## KiCad schematics

Choose two `.kicad_sch` files that KiCad 6 or later saved, or two [`.sch` files](#schematics-of-kicad-5-or-older) of an older KiCad. Each sheet is a file of its own, so compare the sheets one by one. Other sheets on it are listed by name and file, and not opened.

Symbols are matched by their id, then by reference. Reference, value, footprint, other fields, unit and flags such as "do not populate" are listed one by one. What moved by the same distance in the same direction is one row, such as "R1, C3, U2 and 4 more: Moved 12.7 mm". A change in a library symbol is one row for all its uses, and so is the place of texts.

Connections are worked out from wires, junctions, pins, labels and power symbols on this sheet. When a pin is joined with other pins than before, or its net got another name, the row names both nets, such as "R2 pin 1 · connection: VCC → GND". Moving a symbol with its wires changes no connection. A net without a label is named after one of its pins. Connections that lead through other sheets or through the members of a bus are not followed.

A wire that was split or joined at the same place is no change. Neither is saving a file again in another order or with other ids. When the files come from different KiCad versions, settings that only one of them states are counted and not listed. Fields that a person adds and "do not populate" are listed in any version.

Pictures, tables, groups, rule areas, embedded files and unused library symbols are left out. The report says how many there are and how many differ. The numbers of pages and power symbols are mentioned when they differ. The view shows labels and texts as lines.

### Schematics of KiCad 5 or older

A `.sch` file holds the names and places of its symbols. Their pins and drawings are in a library beside it, which is not opened. So pins and connections are not compared, and the report says so. Symbols are shown as crosses. Symbols, fields, labels, wires, junctions, texts and the boxes of other sheets are compared as above. Labels, wires and texts have no ids and are matched by place and by what they say.

A `.sch` file cannot be compared with a `.kicad_sch` file. The conversion writes every symbol, label and wire anew. Open the older file in the newer KiCad, save it, and compare that one.

## Eagle boards and schematics

Choose two `.brd` or two `.sch` files that Eagle 6 or later, or Fusion, saved. Older ones are binary and are refused. So are the `.brd` files of old KiCad versions, and files of other programs. A `.sch` file of KiCad is read as [one](#schematics-of-kicad-5-or-older). Places are in millimeters as in the file, with y upward.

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
