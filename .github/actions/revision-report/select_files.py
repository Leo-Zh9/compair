"""Keep the CAD files of a Git diff and pair files that were moved and edited.

Reads `git diff --raw -z --no-abbrev -M` on stdin. Writes the same entries as --name-status -z to stdout
and notes for the report to a file. Git gives a rename a score, as in R087. A pair made here is a plain R.
"""

import re
import subprocess
import sys
from collections import Counter, defaultdict
from itertools import takewhile

POINTER = re.compile(rb"version https://git-lfs\.github\.com/spec/v1\n(?:ext-.*\n)*oid sha256:[0-9a-f]{64}\nsize (\d+)\n?")


def entries(raw):
    """Yield the status and one or two files, each a path and its object. Links and submodules have None as object."""
    fields = iter(raw.split(b"\0")[:-1])
    for meta in fields:
        *modes, old, new, status = meta.lstrip(b":").split(b" ")
        old, new = (blob if mode.startswith(b"100") else None for mode, blob in zip(modes, (old, new)))
        if status[:1] in b"RC":
            yield status, [(next(fields), old), (next(fields), new)]
        else:
            yield status, [(next(fields), old if status == b"D" else new)]


def models(items):
    """The XML files among these that are MuJoCo models. Most XML files in a repository are something else."""
    blobs = {blob for _, files in items for path, blob in files if blob and path.lower().endswith(b".xml")}
    out, found = cat_file("--batch", blobs) if blobs else b"", set()
    while out:
        header, out = out.split(b"\n", 1)
        blob, _, length = header.split()
        if b"<mujoco" in out[:int(length)]:
            found.add(blob)
        out = out[int(length) + 1:]
    return found


def readable(items, formats):
    """Drop what cannot be read. A rename from or to such a file is an added or a deleted file."""
    items, kept, skipped = list(items), [], 0
    robots = models(items)
    for status, files in items:
        good = [path.lower().endswith(formats) and (blob in robots or not path.lower().endswith(b".xml")) for path, blob in files]
        if all(good):
            kept.append((status, files))
        elif any(good):
            kept.append((b"D", files[:1]) if good[0] else (b"A", files[1:]))
        else:
            skipped += 1
    return kept, skipped


def cat_file(mode, blobs, seconds=None):
    """What Git says about these objects, or as much as it does in time. A partial clone has to load each one."""
    try:
        return subprocess.run(["git", "cat-file", mode], input=b"".join(b + b"\n" for b in blobs), stdout=subprocess.PIPE, check=True, timeout=seconds).stdout
    except subprocess.TimeoutExpired as late:
        return (late.stdout or b"").rpartition(b"\n")[0]


def blob_sizes(blobs, seconds=None):
    """Map each blob to its size. After some seconds the others are left out."""
    found = [line.split() for line in cat_file("--batch-check", blobs, seconds).splitlines()]
    return {blob: int(length[0]) for blob, kind, *length in found if kind == b"blob"}


def lfs_sizes(blobs):
    """Map each blob that is an LFS pointer to the size of the file it stands for."""
    small = [blob for blob, length in blobs.items() if length < 1024]
    out, sizes = cat_file("--batch", small), {}
    while out:
        header, out = out.split(b"\n", 1)
        blob, _, length = header.split()
        pointer = POINTER.fullmatch(out[:int(length)])
        if pointer:
            sizes[blob] = int(pointer[1])
        out = out[int(length) + 1:]
    return sizes


def file_name(path):
    """The name of a file, with its format in small letters."""
    stem, dot, suffix = path.rsplit(b"/", 1)[-1].rpartition(b".")
    return stem + dot + suffix.lower()


def shared_folders(old, new):
    """How many folders two paths have in common, counted from the start and from the end."""
    old, new = old.split(b"/")[:-1], new.split(b"/")[:-1]

    def same(a, b):
        return sum(1 for _ in takewhile(lambda pair: pair[0] == pair[1], zip(a, b)))

    start = same(old, new)
    return start + same(old[start:][::-1], new[start:][::-1])


def closest(path, others):
    """Which of the other files has the folders that fit best, or None when that is not clear."""
    fits = [shared_folders(path, other) for other in others]
    best = max(fits)
    return fits.index(best) if best and fits.count(best) == 1 else None


def by_name(kept, old, new):
    """Pair deleted with added files that have the same name, wherever they are.

    A mesh that is exported again shares almost no bytes with the old one, and a text STL is five times as
    large as a binary one. When a name occurs more than once in the whole diff, two files are a pair only when
    their folders fit each other better than those of any other file, also of one that Git has paired.
    Also return whether such files are left.
    """
    groups = defaultdict(lambda: ([], []))
    for i, (status, files) in enumerate(kept):
        if status != b"A":
            groups[file_name(files[0][0])][0].append((files[0][0], i))
        if status != b"D":
            groups[file_name(files[-1][0])][1].append((files[-1][0], i))
    old, new = set(old), set(new)
    pairs, left = set(), False
    for before, after in groups.values():
        gone, come = ([file for file in files if file[1] in free] for files, free in ((before, old), (after, new)))
        if not gone or not come:
            continue
        found = set()
        if len(before) == len(after) == 1:
            found = {(gone[0][1], come[0][1])}
        elif len(gone) * len(after) + len(before) * len(come) <= 200_000: # more would take minutes
            def match(files, others):
                paths = [path for path, _ in others]
                return {(i, others[k][1]) for path, i in files if (k := closest(path, paths)) is not None}
            found = match(gone, after) & {(i, j) for j, i in match(come, before)}
        pairs |= found
        left |= len(gone) > len(found) < len(come)
    return pairs, left


def by_size(kept, sizes, old, new):
    """Pair deleted with added LFS files that have the same format and exactly the same size.

    Git compares the pointers, and two pointers to unrelated files are already a third alike.
    """
    alike = defaultdict(lambda: ([], []))
    for side, files in enumerate((old, new)):
        for i in files:
            suffix = file_name(kept[i][1][0][0]).rsplit(b".", 1)[-1]
            if suffix != b"stl" and i in sizes: # STL files with equally many triangles have the same size
                alike[suffix, sizes[i]][side].append(i)
    return {(*before, *after) for before, after in alike.values() if len(before) == len(after) == 1}


def renames(kept):
    """Pair files that Git lists as deleted and added. Also return the reasons why some have no pair."""
    old, new = ([i for i, (status, files) in enumerate(kept) if status == side and files[0][1]] for side in (b"D", b"A"))
    blobs = {i: kept[i][1][0][1] for i in old + new}
    lengths = lfs_sizes(blob_sizes(set(blobs.values()))) if old and new else {}
    sizes = {i: lengths[blob] for i, blob in blobs.items() if blob in lengths}
    named, repeated = by_name(kept, old, new)
    pairs = named | by_size(kept, sizes, old, new)
    # When the name points to one file and the size to another, neither is certain.
    uses = Counter(i for pair in pairs for i in pair)
    pairs = [(i, j) for i, j in pairs if uses[i] == uses[j] == 1]
    paired = {i for pair in pairs for i in pair}
    in_lfs = all(any(i in sizes and i not in paired for i in files) for files in (old, new))
    return pairs, repeated, in_lfs


def main():
    formats = tuple(b"." + f.encode() for f in sys.argv[2].split())
    kept, skipped = readable(entries(sys.stdin.buffer.read()), formats)
    pairs, repeated, in_lfs = renames(kept)
    for i, j in pairs:
        kept[j] = (b"R", kept[i][1] + kept[j][1])
    gone = {i for i, _ in pairs}
    for i, (status, files) in enumerate(kept):
        if i not in gone:
            sys.stdout.buffer.write(b"\0".join([status, *(path for path, _ in files), b""]))
    with open(sys.argv[1], "w", encoding="utf-8") as notes:
        if skipped:
            notes.write(f"\nSkipped {skipped} changed file{'s' * (skipped > 1)} in formats that cannot be read.\n")
        if repeated:
            notes.write("\nSeveral files have the same name, and their folders do not show which one became which. "
                        "They are not compared as moved files.\n")
        if in_lfs:
            notes.write("\nSome deleted and added files are stored with Git LFS. Git cannot see their contents, and "
                        "their names and sizes do not point to one clear match, so they are not compared as renamed files.\n")


if __name__ == "__main__":
    main()
