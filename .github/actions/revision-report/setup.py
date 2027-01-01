"""Describe the repository to the pull request that sets up the review, and pick earlier changes that can be an example.

Writes what the comment needs to a JSON file, and the files of these changes to another as `git diff --name-status -z`
does. compare.py goes through them until one shows a change.
"""

import json
import subprocess
import sys
from collections import Counter
from pathlib import Path
from threading import Timer

sys.path.insert(0, str(Path(__file__).parent))
from select_files import blob_sizes, lfs_sizes

SAME = {"STP": "STEP", "IGS": "IGES"}
# CAD formats that cannot be read. Extensions that other programs use as well, such as asm, are left out.
OTHER = ("sldprt sldasm slddrw ipt iam idw f3d f3z catpart catproduct catdrawing prt psm 3dm fcstd scad skp dwg "
         "x_t x_b jt").split()
SECONDS = 20  # to look for an example in a long history, and again to find the smallest files
COMMITS, FILES = 5, 10  # to choose the example from


def extension(path):
    return path.rpartition(b".")[2].lower().decode("ascii", "replace")


def by_format(paths, formats):
    """Numbers by format, the largest first. The words come from the lists above, never from a file name."""
    found = Counter(SAME.get(e.upper(), e.upper()) for e in map(extension, paths) if e in formats)
    return dict(sorted(found.items(), key=lambda item: (-item[1], item[0])))


def fields(stream):
    rest = b""
    while chunk := stream.read1():
        *whole, rest = (rest + chunk).split(b"\0")
        yield from whole


def last_changes(base, formats, specs):
    """The last commits up to base that modified a readable file, each with those files and what Git stores for them."""
    command = ["git", "log", "-z", "--format=%x01%H", "--raw", "--no-abbrev", "--no-renames", "--diff-filter=M", base, "--", *specs]
    found, commit, blob = {}, None, None
    with subprocess.Popen(command, stdout=subprocess.PIPE) as log:
        timer = Timer(SECONDS, log.kill)  # a long history without such commits
        timer.start()
        for field in fields(log.stdout):
            if blob:  # the path of the entry before
                if extension(field) in formats:
                    found.setdefault(commit, {})[field] = blob
                blob = None
            elif field.startswith(b"\x01"):
                if len(found) == COMMITS:
                    break
                commit = field[1:].decode()
            elif field:  # two modes, the old and the new object, and the status
                blob = field.split()[3]
        timer.cancel()
        log.kill()
    return found


def main():
    formats, base, head, status, output, chosen, *specs = sys.argv[1:]
    formats = formats.split()

    def git(*args):
        return subprocess.run(["git", *args], stdout=subprocess.PIPE, check=True).stdout.split(b"\0")[:-1]

    # Of the XML files only the MuJoCo models count, and git grep fails when there are none.
    found = subprocess.run(["git", "grep", "-lzF", "<mujoco", head, "--", ":(icase)*.xml"], stdout=subprocess.PIPE).stdout.split(b"\0")
    models = {path.partition(b":")[2] for path in found}

    def known(paths):
        return [path for path in paths if extension(path) != "xml" or path in models]

    everything = known(git("ls-tree", "-r", "-z", "--name-only", head))
    empty = subprocess.run(["git", "hash-object", "-t", "tree", "/dev/null"], stdout=subprocess.PIPE, check=True, text=True).stdout.strip()
    # Only git diff knows every kind of path that the paths input accepts.
    reviewed = by_format(known(git("diff", "--name-only", "-z", "--no-renames", empty, head, "--", *specs)), formats)
    setup = {"new": status == "A", "reviewed": reviewed, "leftOut": sum(by_format(everything, formats).values()) - sum(reviewed.values()),
             "other": by_format(everything, OTHER)}
    setup["examples"], candidates = [], []
    for commit, files in (last_changes(base, [f for f in formats if f != "xml"], specs) if reviewed else {}).items():
        parent = subprocess.run(["git", "rev-parse", f"{commit}^"], stdout=subprocess.PIPE, check=True, text=True).stdout.strip()
        # The smallest ones are the quickest.
        sizes = blob_sizes(files.values(), SECONDS / COMMITS)
        sizes |= lfs_sizes(sizes)
        smallest = sorted(files, key=lambda path: (sizes.get(files[path], float("inf")), path))[:FILES]
        setup["examples"].append({"base": parent, "head": commit, "files": len(files), "first": len(candidates), "count": len(smallest)})
        candidates += smallest
    with open(output, "w", encoding="utf-8") as file:
        json.dump(setup, file)
    with open(chosen, "wb") as file:
        file.write(b"".join(b"M\0" + path + b"\0" for path in candidates))


main()
