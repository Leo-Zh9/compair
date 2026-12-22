"""Keep the CAD files of a Git diff and pair Git LFS files that were renamed and edited.

Reads `git diff --raw -z --no-abbrev -M` on stdin. Writes the same entries as --name-status -z to stdout
and notes for the report to a file.
"""

import re
import subprocess
import sys
from collections import Counter

POINTER = re.compile(rb"version https://git-lfs\.github\.com/spec/v1\n(?:ext-.*\n)*oid sha256:[0-9a-f]{64}\nsize (\d+)\n?")


def entries(raw):
    """Yield status, object and paths. The object is the one that an added or deleted file has."""
    fields = iter(raw.split(b"\0")[:-1])
    for meta in fields:
        _, _, old, new, status = meta.split(b" ")
        yield status, old if status == b"D" else new, [next(fields) for _ in range(2 if status[:1] in b"RC" else 1)]


def readable(items, formats):
    """Drop what Datum cannot read. A rename from or to such a file is an added or a deleted file."""
    kept, skipped = [], 0
    for status, blob, paths in items:
        good = [path.lower().endswith(formats) for path in paths]
        if all(good):
            kept.append((status, blob, paths))
        elif any(good):
            kept.append((b"D", None, paths[:1]) if good[0] else (b"A", blob, paths[1:]))
        else:
            skipped += 1
    return kept, skipped


def cat_file(mode, blobs):
    return subprocess.run(["git", "cat-file", mode], input=b"".join(b + b"\n" for b in blobs), stdout=subprocess.PIPE, check=True).stdout


def lfs_sizes(blobs):
    """Map each blob that is an LFS pointer to the size of the file it stands for."""
    found = [line.split() for line in cat_file("--batch-check", blobs).splitlines()]
    small = [blob for blob, kind, *length in found if kind == b"blob" and int(length[0]) < 1024]
    out, sizes = cat_file("--batch", small), {}
    while out:
        header, out = out.split(b"\n", 1)
        blob, _, length = header.split()
        pointer = POINTER.fullmatch(out[:int(length)])
        if pointer:
            sizes[blob] = int(pointer[1])
        out = out[int(length) + 1:]
    return sizes


def lfs_renames(kept):
    """Pair a deleted with an added LFS file. Also return whether files of both kinds are left.

    Git compares the pointers, and two pointers to unrelated files are already a third alike. So only the
    file name or the exact size counts, and only when nothing else in the diff has the same.
    """
    loose = [i for i, (status, blob, _) in enumerate(kept) if status in (b"A", b"D") and blob]
    sizes = lfs_sizes({kept[i][1] for i in loose}) if loose else {}
    name = lambda i: kept[i][2][0].rsplit(b"/", 1)[-1]
    suffix = lambda i: name(i).rsplit(b".", 1)[-1].lower()
    size = lambda i: sizes.get(kept[i][1])
    names = Counter((kept[i][0], name(i)) for i in loose)
    alike = Counter((kept[i][0], suffix(i), size(i)) for i in loose)
    old, new = ([i for i in loose if kept[i][0] == status and size(i) is not None] for status in (b"D", b"A"))
    by_name = {name(j): j for j in new}
    by_size = {(suffix(j), size(j)): j for j in new}
    pairs = set()
    for i in old:
        j = by_name.get(name(i))
        # Git also asks that at least half of a renamed file is the same.
        if (j is not None and names[b"D", name(i)] == names[b"A", name(i)] == 1
                and 2 * min(size(i), size(j)) >= max(size(i), size(j))):
            pairs.add((i, j))
        key = suffix(i), size(i)
        # STL files with equally many triangles have the same size.
        if key in by_size and key[0] != b"stl" and alike[b"D", *key] == alike[b"A", *key] == 1:
            pairs.add((i, by_size[key]))
    # When the name points to one file and the size to another, neither is certain.
    uses = Counter(i for pair in pairs for i in pair)
    pairs = [(i, j) for i, j in pairs if uses[i] == uses[j] == 1]
    return pairs, len(old) > len(pairs) < len(new)


def main():
    formats = tuple(b"." + f.encode() for f in sys.argv[2].split())
    kept, skipped = readable(entries(sys.stdin.buffer.read()), formats)
    pairs, left = lfs_renames(kept)
    for i, j in pairs:
        kept[j] = (b"R", None, kept[i][2] + kept[j][2])
    gone = {i for i, _ in pairs}
    for i, (status, _, paths) in enumerate(kept):
        if i not in gone:
            sys.stdout.buffer.write(b"\0".join([status, *paths, b""]))
    with open(sys.argv[1], "w", encoding="utf-8") as notes:
        if skipped:
            notes.write(f"\nSkipped {skipped} changed file{'s' * (skipped > 1)} that Datum cannot read.\n")
        if left:
            notes.write("\nSome deleted and added files are stored with Git LFS. Git cannot see their contents, and "
                        "their names and sizes do not point to one clear match, so Datum did not compare them as renamed files.\n")


main()
