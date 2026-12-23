"""Describe the repository to the pull request that sets up the review, and pick an earlier change as an example.

Writes what the comment needs to a JSON file, and the example's files to another as `git diff --name-status -z` does.
"""

import json
import subprocess
import sys
from collections import Counter
from threading import Timer

SAME = {"STP": "STEP", "IGS": "IGES"}
# CAD formats that Datum does not read. Extensions that other programs use as well, such as asm, are left out.
OTHER = ("sldprt sldasm slddrw ipt iam idw f3d f3z catpart catproduct catdrawing prt psm 3dm fcstd scad skp dwg "
         "x_t x_b jt").split()
SECONDS = 20  # to look for an example in a long history
MOST = 3  # files in the example, as many as the standard comment shows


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


def last_change(base, formats, specs):
    """The last commit up to base that modified a readable file, and those files."""
    command = ["git", "log", "-z", "--format=%x01%H", "--name-only", "--no-renames", "--diff-filter=M", base, "--", *specs]
    commit, files = None, []
    with subprocess.Popen(command, stdout=subprocess.PIPE) as log:
        timer = Timer(SECONDS, log.kill)  # a long history without such a commit
        timer.start()
        for field in fields(log.stdout):
            if field.startswith(b"\x01"):
                if files:
                    break
                commit = field[1:].decode()
            elif extension(field) in formats:
                files.append(field.removeprefix(b"\n"))
        timer.cancel()
        log.kill()
    return commit, files


def main():
    formats, base, head, status, output, chosen, *specs = sys.argv[1:]
    formats = formats.split()

    def git(*args):
        return subprocess.run(["git", *args], stdout=subprocess.PIPE, check=True).stdout.split(b"\0")[:-1]

    everything = git("ls-tree", "-r", "-z", "--name-only", head)
    empty = subprocess.run(["git", "hash-object", "-t", "tree", "/dev/null"], stdout=subprocess.PIPE, check=True, text=True).stdout.strip()
    # Only git diff knows every kind of path that the paths input accepts.
    reviewed = by_format(git("diff", "--name-only", "-z", "--no-renames", empty, head, "--", *specs), formats)
    setup = {"new": status == "A", "reviewed": reviewed, "leftOut": sum(by_format(everything, formats).values()) - sum(reviewed.values()),
             "other": by_format(everything, OTHER)}
    commit, files = last_change(base, formats, specs) if reviewed else (None, [])
    if files:
        parent = subprocess.run(["git", "rev-parse", f"{commit}^"], stdout=subprocess.PIPE, check=True, text=True).stdout.strip()
        setup["example"] = {"base": parent, "head": commit, "files": len(files)}
    with open(output, "w", encoding="utf-8") as file:
        json.dump(setup, file)
    with open(chosen, "wb") as file:
        file.write(b"".join(b"M\0" + path + b"\0" for path in files[:MOST]))


main()
