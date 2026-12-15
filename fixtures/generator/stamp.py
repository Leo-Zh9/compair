"""Header timestamp pinning shared by the fixture and workload generators."""

import re

STAMP = re.compile(r"(FILE_NAME\('[^']*',')\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(')")


def pin_timestamp(path):
    """FreeCAD writes the export time into the header. Pinning it makes the
    fixtures byte-reproducible, so file hashes in results stay comparable."""
    with open(path) as f:
        text = f.read()
    with open(path, "w") as f:
        f.write(STAMP.sub(r"\g<1>2000-01-01T00:00:00\g<2>", text, count=1))
