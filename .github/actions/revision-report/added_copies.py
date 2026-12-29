"""Optional Git blob identity check for additions. Does not inspect geometry."""

import os
import re
import subprocess
import tempfile
import time

# Never let a large tree hold up the optional summary. The Action runs on Linux.
TREE_LIMIT = 8 * 1024 * 1024
TIMEOUT = 3
CANDIDATES = 128


def remaining(deadline):
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise TimeoutError("copy inspection deadline")
    return seconds


def git_environment():
    return {**os.environ, "GIT_NO_REPLACE_OBJECTS": "1", "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0",
            "GIT_ALLOW_PROTOCOL": ""}


def tree(revision, deadline):
    if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", revision):
        raise ValueError("expected a resolved immutable commit")
    env = git_environment()
    kind = subprocess.check_output(["git", "cat-file", "-t", revision], timeout=remaining(deadline),
                                   env=env, stderr=subprocess.DEVNULL).strip()
    if kind != b"commit":
        raise ValueError("expected a commit object")
    with tempfile.TemporaryFile() as output:
        run = subprocess.run(["bash", "-c", 'ulimit -c 0 && ulimit -f "$1" || exit 1; shift; exec "$@"',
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
            entries[path] = (mode, oid) if mode in (b"100644", b"100755") and kind == b"blob" else None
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
    return content.startswith((b"version https://git-lfs.github.com/spec/v1",
                               b"version https://hawser.github.com/spec/v1"))


def existing_copies(base, head, additions, seconds=TIMEOUT, for_policy=False):
    """An added regular blob identical to an unchanged path in both revisions.

    The conservative scope excludes new-new duplicates, deleted originals,
    symlinks and ordinary LFS pointers. Only added paths, never the original
    path or blob ID, are returned. Failure leaves the addition unannotated.

    For a policy on additions a copy decides the check. The same pointer names the
    same object, so it counts, and without reading content every addition is checked.
    """
    if not additions or seconds <= 0:
        return set()
    deadline = time.monotonic() + min(seconds, TIMEOUT)
    try:
        before, after = tree(base, deadline), tree(head, deadline)
        existing = set()
        for path, entry in before.items():
            if entry is not None and after.get(path) == entry:
                existing.add(entry[1])
        copies, pointers = set(), {}
        for name in additions if for_policy else additions[:CANDIDATES]:
            path = os.fsencode(name)
            if path in before:
                continue
            entry = after.get(path)
            if entry is None or entry[1] not in existing:
                continue
            if not for_policy:
                oid = entry[1]
                if time.monotonic() >= deadline:
                    break
                if oid not in pointers:
                    pointers[oid] = is_lfs_pointer(oid, deadline)
                if pointers[oid]:
                    continue
            copies.add(name)
        return copies
    except (OSError, subprocess.SubprocessError, ValueError):
        return set()
