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

# These two tie the shape of a part, or its place in the assembly, to a representation. Nothing names them.
TIE = re.compile(rb"=\s*(?:SHAPE_DEFINITION|CONTEXT_DEPENDENT_SHAPE)_REPRESENTATION\s*\(([^;]*);", re.I)
SHAPE_OF = re.compile(rb"#0*(\d+)\s*=\s*PRODUCT_DEFINITION_SHAPE\s*\(((?:[^';]|'[^']*')*);", re.I)
OWNER = re.compile(rb"#0*(\d+)\s*=\s*(?:PRODUCT_DEFINITION(?:_WITH_ASSOCIATED_DOCUMENTS)?|NEXT_ASSEMBLY_USAGE_OCCURRENCE)\s*\(", re.I)
# Only what holds solids or surfaces. Triangles, sketches and the like can stand beside the part, and nothing names them.
REPRESENTATION = re.compile(rb"#0*(\d+)\s*=\s*(?:(?:ADVANCED|FACETED|ELEMENTARY)_BREP|(?:NON_)?MANIFOLD_SURFACE"
                            rb"|GEOMETRICALLY_BOUNDED_SURFACE)_SHAPE_REPRESENTATION\s*\(", re.I)
NUMBER = re.compile(rb"#0*(\d+)")

CUT_OFF = "the file is cut off, and its end is missing. Download or export it again."
SHAPES_LOST = "the file is damaged, and parts may be missing from it. Download or export it again."
OTHER_LOST = "data such as a color or a property is missing from the file"


def untied(data: bytes, named: set[bytes]) -> bool:
    """Whether a part has lost its shape, or a placement its place, with the one line that says it."""
    tied = {n for line in TIE.findall(data) for n in NUMBER.findall(line)}
    owners, whole, lost = set(OWNER.findall(data)), set(), set()
    for shape, line in SHAPE_OF.findall(data):
        of = NUMBER.findall(IGNORED.sub(b"", line))
        if of and of[-1] in owners:
            (whole if shape in tied else lost).add(of[-1])
    # A part can have another shape definition, for a property.
    return bool(lost - whole) or any(i not in named for i in REPRESENTATION.findall(data))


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
    named = set(NAMED.findall(data))
    if untied(data, named):
        return SHAPES_LOST, True
    if not named - set(KNOWN.findall(data)):
        return None, False
    entities = [IGNORED.sub(b"", e) for e in ENTITY.split(data)]
    known = {n for e in entities for n in KNOWN.findall(e)}
    lost = [e for e in entities if any(n not in known for n in NAMED.findall(e))]
    if not lost:
        return None, False
    shapes = any(SHAPE.search(t) and not OTHER.search(t) for e in lost for t in TYPE.findall(e.upper()))
    return (SHAPES_LOST, True) if shapes else (OTHER_LOST, False)
