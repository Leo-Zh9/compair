"""Whether a STEP file is damaged. The kernel drops what it cannot read and says that all is well, or it
crashes, so a part would seem to be reshaped or removed. The browser has the same rules in damagedStep.ts, and
the tests of both read the cases in site/scripts/damaged-step.json."""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator

TEXT = re.compile(rb"'[^']*'")
BETWEEN = re.compile(rb";\s*(?=[#/])")
ENTITY = re.compile(rb"#\d+\s*(?:=|/\*)")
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
PLACED = re.compile(rb"#0*(\d+)\s*=\s*NEXT_ASSEMBLY_USAGE_OCCURRENCE\s*\(((?:[^';]|'[^']*')*);", re.I)
SHAPES = re.compile(rb"#0*(\d+)\s*=\s*(?!CONTEXT_DEPENDENT_)\w*SHAPE_REPRESENTATION\s*\(", re.I)
RELATED = re.compile(rb"=\s*SHAPE_REPRESENTATION_RELATIONSHIP\s*\(((?:[^';]|'[^']*')*);", re.I)
BODY = re.compile(rb"#0*(\d+)\s*=\s*(?:MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|FACETED_BREP|SHELL_BASED_SURFACE_MODEL"
                  rb"|TESSELLATED_(?:SOLID|SHELL))\s*\(", re.I)
HOLDS = re.compile(rb"=\s*\w*SHAPE_REPRESENTATION\s*\(((?:[^';]|'[^']*')*);", re.I)
# Only what holds solids or surfaces. Triangles, sketches and the like can stand beside the part, and nothing names them.
REPRESENTATION = re.compile(rb"#0*(\d+)\s*=\s*(?:(?:ADVANCED|FACETED|ELEMENTARY)_BREP|(?:NON_)?MANIFOLD_SURFACE"
                            rb"|GEOMETRICALLY_BOUNDED_SURFACE)_SHAPE_REPRESENTATION\s*\(", re.I)
NUMBER = re.compile(rb"#0*(\d+)")

# An entity as nearly all are written. Only what differs from it is read byte by byte, which takes long.
# No comment or text here holds what looks like the start of an entity or the end of the file, and no comment what
# looks like the start of a reference.
BLANK = rb"(?:[\0- ]++|/\*[^*;,(]*+(?:\*(?!/)[^*;,(]*+)*+\*/)*+"
VALUE = (rb"(?:[\0- ]++|[-+.]|[A-Z_][A-Z0-9_]*+(?![a-z])|[a-z_][a-z0-9_]*+(?![A-Z])|\d[\d.]*+(?:[Ee][-+]?+\d*+)?+(?![A-Za-z_])"
         rb"|'(?:[^';]|''|;(?![\0- ]*+[#/Ee]))*+'|/\*[^*;,(]*+(?:\*(?!/)[^*;,(]*+)*+\*/|,%b(?:#\d++(?![A-Za-z_])|[$*])?+)" % BLANK)
LIST = VALUE
for _ in range(6):  # lists in lists
    LIST = rb"(?:%b|\(%b(?:#\d++(?![A-Za-z_])|[$*])?+%b*+\))" % (VALUE, BLANK, LIST)
SOUND = re.compile(rb"(?:#\d++%b=%b(?:[A-Z_][A-Z0-9_]*+%b)?+(?=\()%b%b;%b)*+" % (BLANK, BLANK, BLANK, LIST, BLANK, BLANK))
KNOWN = re.compile(rb"(?:^|;)%b#0*(\d+)%b=" % (BLANK, BLANK))
NAMED = re.compile(rb"[(,]%b#0*(\d+)" % BLANK)
IGNORED = re.compile(rb"'(?:[^']|'')*+'|/\*.*?\*/", re.S)

SPACE = re.compile(rb"[\0- ]*+")
START = re.compile(rb"#0*(\d*)")
END = re.compile(rb"END-ISO-10303-21", re.I)
IN_TEXT = re.compile(rb"[^'#;]*")
IN_NUMBER = re.compile(rb"[(,#+-][\d.]*\d\Z")
ALLOWED = frozenset(b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-+.,()#$*=;'\"/!&@")

CUT_OFF = "the file is cut off, and its end is missing. Download or export it again."
SHAPES_LOST = "the file is damaged, and parts may be missing from it. Download or export it again."
OTHER_LOST = "data such as a color or a property is missing from the file"


def numbers(line: bytes) -> list[bytes]:
    return NUMBER.findall(TEXT.sub(b"", line))


def untied(data: bytes) -> bool:
    """Whether a part has lost its shape, or a placement its place, with the one line that says it."""
    tied = {n for line in TIE.findall(data) for n in numbers(line)}
    owners, whole, lost = set(OWNER.findall(data)), set(), set()
    for shape, line in SHAPE_OF.findall(data):
        of = numbers(line)
        if of and of[-1] in owners:
            (whole if shape in tied else lost).add(of[-1])
    lost -= whole  # a part can have another shape definition, for a property
    if lost:
        # Some programs list a part that has no shape. Then no assembly holds it, and no shape is left over.
        shapes = set(SHAPES.findall(data)) - tied
        for line in RELATED.findall(data):
            pair = set(numbers(line))
            if pair & tied:
                shapes -= pair
        bodies = set(BODY.findall(data)).difference(*map(numbers, HOLDS.findall(data)))
        if shapes or bodies or any(not lost.isdisjoint((one, *numbers(line))) for one, line in PLACED.findall(data)):
            return True
    return bool(set(REPRESENTATION.findall(data)) - set(re.findall(rb"[(,]\s*#0*(\d+)", data)))


def skipper(data: bytes) -> Callable[[int], int]:
    """Finds where the blanks and comments end that begin at a place. A text can hold the start of a comment many
    times, so what was read once is not read again."""
    begin, close, after = 0, -1, {}

    def skip(i: int) -> int:
        nonlocal begin, close
        ends = []
        while data.startswith(b"/*", i := SPACE.match(data, i).end()):
            if not begin <= i + 2 <= close:
                begin, close = i + 2, data.find(b"*/", i + 2)
                close = len(data) if close < 0 else close
            if close == len(data):
                break
            i = close + 2
            ends.append(i)
            if i in after:
                i = after[i]
                break
        after.update(dict.fromkeys(ends, i))
        return i

    return skip


def entities(data: bytes) -> Iterator[bytes]:
    skip, start = skipper(data), 0
    for blank in BETWEEN.finditer(data):
        at = blank.start() >= start and skip(blank.end())
        if at and ENTITY.match(data, at):
            yield data[start:blank.start()]
            start = at
    yield data[start:]


def shapes_missing(data: bytes, missing: set[bytes]) -> bool:
    for entity in entities(data):
        entity = TEXT.sub(b"", entity)
        if not missing.isdisjoint(NUMBER.findall(entity)) and any(
                SHAPE.search(t) and not OTHER.search(t) for t in TYPE.findall(entity.upper())):
            return True
    return False


def scan(data: bytes) -> tuple[int, bool, set[bytes]]:
    """Where the end of the file is written, or -1, whether an entity is not written by the grammar of the format
    or stands there twice, and the numbers that are named and nowhere in the file."""
    known, named, sound, broken, i, last = set(), set(), [], False, 0, 0
    text = odd = unclear = False  # unclear: nobody knows where its texts end
    depth = None  # of the lists of this entity. None: it is no entity
    skip = skipper(data)
    while i < len(data):
        c = data[i]
        if c <= 32:
            i += 1
        elif c == 35:  # #
            start = last == 59 and START.match(data, i)  # also ends a text: some programs do not double a quote in a name
            at = skip(start.end()) if start else 0
            if start and data.startswith(b"=", at):
                end = i if text else SOUND.match(data, i).end()
                if end > i:
                    sound.append(data[i:end])
                    ids = KNOWN.findall(sound[-1])
                    broken |= len(set(ids)) < len(ids) or not known.isdisjoint(ids)
                    known.update(ids)
                    i, depth = end, None
                    continue
                broken |= not text and (start[1] or b"0") in known
                known.add(start[1] or b"0")
                text = odd = unclear = False
                i, last, depth = at + 1, 61, 0
                continue
            number = NUMBER.match(data, i)
            if not text:
                if not number or last not in b"(,":
                    odd = True
                else:
                    named.add(number[1])
            i, last = number.end() if number else i + 1, c
        elif c == 39:  # '
            if text and data[i + 1:i + 2] == b"'":
                i += 1
            else:
                at = skip(i + 1) if text else 0
                beside = data[at:at + 1] if text else bytes([last])
                unclear |= beside not in ((b",", b")") if text else (b",", b"("))
                text = not text
            i, last = i + 1, c
        elif not text and data.startswith(b"/*", i):
            i = data.find(b"*/", i + 2) + 2
            if i == 1:
                return -1, broken, set()
        elif last == 59 and END.match(data, i):
            break
        elif text:
            i, last = (IN_TEXT.match(data, i).end(), 0) if c != 59 else (i + 1, c)
        else:
            before = data[i - 1:i]
            if c == 40:
                depth = depth if depth is None else depth + 1
            elif c == 41:
                depth = depth if depth is None else depth - 1
            elif c == 59:
                broken |= not unclear and depth is not None and (depth != 0 or odd)
                depth = None
            elif (c not in ALLOWED or (c == 61 and depth) or (c in b"$*" and last not in b"(,")
                  or (before + data[i:i + 1]).isalpha() and before.isupper() != (c < 97)
                  or data[i:i + 1].isalpha() and c not in b"eE" and before.isdigit() and IN_NUMBER.search(data, max(0, i - 99), i)):
                odd = True
            i, last = i + 1, c
    else:
        return -1, broken, set()
    # Texts can hold numbers as well, but reading around them takes long, and nearly every file is sound.
    if any(not known.issuperset(NAMED.findall(part)) for part in sound):
        named.update(*(NAMED.findall(IGNORED.sub(b"", part)) for part in sound))
    return i, broken, named - known


def damage(data: bytes) -> tuple[str | None, bool]:
    """What is wrong with the file, or None, and whether shapes can be lost. Entities name each other by
    number. Where one is named that is nowhere in the file, something is lost."""
    end, broken, missing = scan(data)
    if end < 0:
        return CUT_OFF, True
    if b"\0" in data[:end] or broken or (missing and shapes_missing(data, missing)) or untied(data[:end]):
        return SHAPES_LOST, True
    return (OTHER_LOST, False) if missing else (None, False)
