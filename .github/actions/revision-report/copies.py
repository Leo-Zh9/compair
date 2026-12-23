#!/usr/bin/env python3
"""Find the added files that are exact copies of another file.

Usage: copies.py REVISION, with the added paths on stdin, each ended by a zero byte. Prints a JSON object
from the path of each copy to the path of the other file. A pointer of Git LFS names the content, so two
files in LFS are compared too.
"""

import json
import os
import subprocess
import sys


def copies(tree, added):
    """tree maps every file to its object. A file that was there before is a better answer than another added one."""
    first = {}
    for path in sorted(tree, key=lambda path: (path in added, path)):
        first.setdefault(tree[path], path)
    return {path: first[tree[path]] for path in added if path in tree and first[tree[path]] != path}


def main():
    added = {os.fsdecode(path) for path in sys.stdin.buffer.read().split(b"\0") if path}
    listed = subprocess.run(["git", "ls-tree", "-r", "-z", "--full-tree", sys.argv[1]], stdout=subprocess.PIPE, check=True).stdout
    tree = {}
    for entry in filter(None, listed.split(b"\0")): # MODE TYPE OBJECT<tab>PATH
        about, path = entry.split(b"\t", 1)
        mode, _, blob = about.split()
        if mode.startswith(b"100"): # a link or a submodule has no content of its own
            tree[os.fsdecode(path)] = blob
    json.dump(copies(tree, added), sys.stdout)


if __name__ == "__main__":
    main()
