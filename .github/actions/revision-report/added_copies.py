"""Draft byte-identity check for additions. Does not inspect geometry."""

import os
import re
import subprocess
import tempfile
import time

# Never let a large tree hold up the optional summary. The Action runs on Linux.
TREE_LIMIT = 8 * 1024 * 1024
TIMEOUT = 3


def remaining(deadline):
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise TimeoutError("copy inspection deadline")
    return seconds


def git_environment():
    return {**os.environ, "GIT_NO_REPLACE_OBJECTS": "1", "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"}


def tree(revision, deadline):
    if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", revision):
        raise ValueError("expected a resolved immutable commit")
    env = git_environment()
    kind = subprocess.check_output(["git", "cat-file", "-t", revision], timeout=remaining(deadline),
                                   env=env, stderr=subprocess.DEVNULL).strip()
    if kind != b"commit":
        raise ValueError("expected a commit object")
    with tempfile.TemporaryFile() as output:
        run = subprocess.run(["bash", "-c", 'ulimit -f "$1"; shift; exec "$@"',
                              "bash", str(TREE_LIMIT // 1024), "git", "ls-tree",
                              "-r", "-z", "--full-tree", revision], stdout=output,
                             stderr=subprocess.DEVNULL, timeout=remaining(deadline), env=env)
        if run.returncode != 0 or output.tell() > TREE_LIMIT:
            return {}
        output.seek(0)
        entries = {}
        for entry in output.read().split(b"\0")[:-1]:
            header, path = entry.split(b"\t", 1)
            mode, kind, oid = header.split(b" ")
            entries[path] = oid if mode in (b"100644", b"100755") and kind == b"blob" else None
        return entries


def is_lfs_pointer(oid, deadline):
    # A normal large model needs no content read. Pointer identity proves only
    # the identity of a reference, not that its external bytes can be read.
    size = int(subprocess.check_output(["git", "cat-file", "-s", oid],
                                       timeout=remaining(deadline), env=git_environment(), stderr=subprocess.DEVNULL))
    if size >= 1024:
        return False
    content = subprocess.check_output(["git", "cat-file", "blob", oid],
                                      timeout=remaining(deadline), env=git_environment(), stderr=subprocess.DEVNULL)
    return content.startswith(b"version https://git-lfs.github.com/spec/v1")


def existing_copies(base, head, additions):
    """An added regular blob identical to an unchanged path in both revisions.

    The conservative scope excludes new-new duplicates, deleted originals,
    symlinks and LFS pointers. Failure leaves the addition unannotated.
    """
    deadline = time.monotonic() + 2 * TIMEOUT
    try:
        before, after = tree(base, deadline), tree(head, deadline)
        existing = {}
        for path, oid in sorted(before.items()):
            if oid is not None and after.get(path) == oid:
                existing.setdefault(oid, path)
        copies, pointers = {}, {}
        for name in additions:
            path = os.fsencode(name)
            if path in before:
                continue
            oid = after.get(path)
            source = existing.get(oid)
            if source is None or source == path:
                continue
            if time.monotonic() >= deadline:
                break
            if oid not in pointers:
                pointers[oid] = is_lfs_pointer(oid, deadline)
            if pointers[oid]:
                continue
            copies[name] = os.fsdecode(source)
        return copies
    except (OSError, subprocess.SubprocessError, ValueError):
        return {}
