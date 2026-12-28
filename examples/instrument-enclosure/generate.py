"""A deliberately small, original enclosure assembly used for revision review."""
import argparse
import re
from pathlib import Path

import cadquery as cq

REVISION = 2


def block(x, y, z, center):
    return cq.Workplane("XY").box(x, y, z).translate(center)


def shell(revision):
    # Flat-bottom instrument housing with an open top and four rounded corners.
    outer = block(120, 84, 24, (0, 0, 12)).edges("|Z").fillet(5)
    inner = block(114, 78, 24, (0, 0, 15)).edges("|Z").fillet(2)
    tray = outer.cut(inner)
    port_width = 14 if revision == 1 else 30
    tray = tray.cut(block(port_width, 10, 10, (26, -42, 12)))
    # Three front ventilation slots remain unchanged.
    for x in (-39, -29, -19):
        tray = tray.cut(block(4, 10, 11, (x, -42, 13)))
    for x in (-44, 44):
        for y in (-27, 27):
            boss = cq.Workplane("XY").circle(5).circle(2).extrude(7).translate((x, y, 3))
            tray = tray.union(boss)
    # Internal rails support the carrier at both positions.
    for x in (-24, 24):
        tray = tray.union(block(6, 64, 7, (x, 0, 6.5)))
    return tray


def carrier():
    # A perforated mounting plate with a raised pad. Shape unchanged between revisions.
    plate = block(66, 34, 2, (0, 0, 0)).edges("|Z").fillet(2)
    for x in (-25, 25):
        for y in (-10, 10):
            plate = plate.cut(cq.Workplane("XY").circle(2).extrude(4, both=True).translate((x, y, 0)))
    pad = block(30, 20, 5, (0, 0, 3.5)).edges("|Z").fillet(1)
    return plate.union(pad)


def guide():
    # New C-shaped cable guide, open at the top.
    return (block(18, 15, 11, (0, 0, 5.5))
            .cut(block(10, 17, 9, (0, 0, 6.5))))


def build(revision):
    assembly = cq.Assembly(name="instrument_enclosure")
    assembly.add(shell(revision), name="enclosure_shell")
    # Reposition the carrier 14 mm to make room for a larger connector.
    assembly.add(carrier(), name="mounting_carrier",
                 loc=cq.Location(cq.Vector(0, -7 if revision == 1 else 7, 11)))
    if revision == 2:
        assembly.add(guide(), name="cable_guide",
                     loc=cq.Location(cq.Vector(11, -22, 3)))
    return assembly


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(REVISION).export(str(args.output), "STEP")
    # Export time is not geometry; normalize it for reproducible fixtures.
    text = args.output.read_text()
    text = re.sub(r"(FILE_NAME\('[^']*',\s*')\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(')",
                  r"\g<1>2000-01-01T00:00:00\g<2>", text, count=1)
    args.output.write_text("\n".join(line.rstrip() for line in text.splitlines()) + "\n")
