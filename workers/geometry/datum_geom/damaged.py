"""Whether a STEP file is damaged. The kernel drops what it cannot read and says that all is well, or it
crashes, so a part would seem to be reshaped or removed. The browser has the same rules in damagedStep.ts."""

from __future__ import annotations

import re

END = re.compile(rb"END-ISO-10303-21", re.I)
KNOWN = re.compile(rb"(?:^|;)\s*#0*(\d+)\s*=")
NAMED = re.compile(rb"[(,]\s*#0*(\d+)")
ENTITY = re.compile(rb";\s*(?=#\d+\s*=)")
IGNORED = re.compile(rb"'[^']*'|/\*.*?\*/", re.S)
TYPE = re.compile(rb"[A-Z]\w*(?=\s*\()")
# What refers to shapes, their places, their units or the tree of the assembly, by the words in its type.
SHAPE = re.compile(
    rb"FACE|SHELL|SOLID|BREP|EDGE|VERTEX|LOOP|CURVE|PLANE|LINE|CIRCLE|ELLIPSE|HYPERBOLA|PARABOLA|VECTOR|PLACEMENT"
    rb"|TRANSFORMATION|SHAPE_REPRESENTATION|SHAPE_DEFINITION|DEFINITION_SHAPE|REPRESENTATION_RELATIONSHIP"
    rb"|REPRESENTATION_MAP|MAPPED|GEOMETRIC|LENGTH|CONVERSION|GLOBAL|USAGE"
    rb"|^PRODUCT(?:_DEFINITION(?:_FORMATION.*|_WITH.*)?)?$")
OTHER = re.compile(rb"STYLE|(?<!RE)PRESENTATION|ANNOTATION|DRAUGHTING|TOLERANCE|DATUM|DIMENSION|CONSTRUCTIVE")

CUT_OFF = "the file is cut off, and its end is missing"
SHAPES_LOST = "the file is damaged, and parts may be missing from it"
OTHER_LOST = "data such as a color or a property is missing from the file"


def damage(data: bytes) -> tuple[str | None, bool]:
    """What is wrong with the file, or None, and whether shapes can be lost. Entities name each other by
    number. Where one is named that is nowhere in the file, something is lost."""
    ends = [m.start() for m in END.finditer(data, max(0, len(data) - 65536))] or [m.start() for m in END.finditer(data)]
    if not ends:
        return CUT_OFF, True
    data = data[:ends[-1]]
    if b"\0" in data:
        return SHAPES_LOST, True
    # Texts can hold numbers as well, but reading around them takes long, and nearly every file is sound.
    if not set(NAMED.findall(data)) - set(KNOWN.findall(data)):
        return None, False
    entities = [IGNORED.sub(b"", e) for e in ENTITY.split(data)]
    known = {n for e in entities for n in KNOWN.findall(e)}
    lost = [e for e in entities if any(n not in known for n in NAMED.findall(e))]
    if not lost:
        return None, False
    shapes = any(SHAPE.search(t) and not OTHER.search(t) for e in lost for t in TYPE.findall(e.upper()))
    return (SHAPES_LOST, True) if shapes else (OTHER_LOST, False)
