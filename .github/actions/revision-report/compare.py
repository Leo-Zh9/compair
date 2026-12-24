"""Compare the changed files, the smallest first and several at a time.

report.sh starts this with the commits in BASE and HEAD and the list of files in $RUNNER_TEMP/datum-files.
A file goes by its number in that list. Its result is there as soon as datum-json/NUMBER.done exists. That holds the
exit code and which attempt it is from: 0 or 1 with a report, 2 for an error, 65 for a file in a format that cannot be read,
66 for a damaged file, 124 when the time ran out and 137 when the memory did. The tool writes
datum-json/NUMBER.ATTEMPT/report.json and no other result.
A file that fails, never ends or needs too much memory does not stop the others.
"""

import contextlib
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from result_file import load
from results import DEFAULT, FOLDER, RESULTS, STARTED, TIME_LIMIT, is_step, read_files, tells, timed_out

SITE = Path(__file__).resolve().parents[3] / "site"
# Seconds for one file. They are only there for a comparison that would never end.
STEP_LIMIT = 1800
OTHER_LIMIT = 600
# A file that takes longer than this while others wait is put aside and tried again after them.
FIRST_TRY = 180
LATE, MEMORY = 124, 137
NO_MEMORY = re.compile(rb"out of memory|allocation failed|cannot allocate|bad_alloc|MemoryError", re.I)
POINTER = re.compile(rb"version https://git-lfs\..*size (\d+)\n?", re.S)

# The pull request that sets up the review gets an example from an earlier commit. The first comment must not wait
# long for it: a file gets this many seconds while others are left, and after so many no further file is tried.
EXAMPLE_FILE = 40
EXAMPLE_FILES = 90
# Git LFS counts what it sends, so all files that are tried may load this many bytes together.
EXAMPLE_LFS = 100_000_000

setup = (FOLDER / "datum-setup.json").read_text(encoding="utf-8")
examples = json.loads(setup)["examples"] if setup else []
BASE, HEAD = os.environ["BASE"], os.environ["HEAD"]
FAIL_ON, STL_DIR = ("" if setup else os.environ.get(key, "") for key in ("FAIL_ON", "STL_DIR"))
deadline = STARTED + (min(TIME_LIMIT or DEFAULT, DEFAULT) if setup else TIME_LIMIT or float("inf"))

# How many files are compared at the same time. The largest mesh that is accepted can need 3 GB.
MEMORY_KB = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") // 1024 * 4 // 5
SLOTS = max(min(os.cpu_count() or 1, MEMORY_KB // 3_000_000), 1)
free = SLOTS
turn = threading.Condition()
running = set()
threads = []
results = {}  # the exit code and the attempt of each file that has a result
cut = set()  # files that ran out of time, or a part of them did, and that can have more
stopping = False


def commits(i):
    """The two commits to compare for a file."""
    for example in examples:
        if i < example["first"] + example["count"]:
            return example["base"], example["head"]
    return BASE, HEAD


def size(rev, path):
    """The bytes of a file, and its pointer when it is in Git LFS. The pointer names the size."""
    def git(*args):
        return subprocess.run(["git", "cat-file", *args, f"{rev}:{path}"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout
    length = int(git("-s") or 0)  # nothing when it is not a file, which the comparison reports
    pointer = POINTER.fullmatch(git("blob")) if 0 < length < 1024 else None
    return (int(pointer[1]), pointer[0]) if pointer else (length, None)


def run(command, output, log, seconds, slots, folder=None):
    """Run a tool with a limit of time, its share of the memory and files of at most 2 GB. Return its exit code."""
    seconds = min(seconds, deadline - time.time())
    if seconds < 1:
        return LATE
    limited = ["bash", "-c", 'ulimit -d "$0" -f 2000000; exec "$@"', str(MEMORY_KB * slots // SLOTS), *command]
    with open(output, "wb") as out, turn:
        if stopping:
            return LATE
        process = subprocess.Popen(limited, stdin=subprocess.DEVNULL, stdout=out, stderr=log, cwd=folder, start_new_session=True)
        running.add(process)
    try:
        code = process.wait(seconds)
    except subprocess.TimeoutExpired:
        code = LATE
    end([process])
    with turn:
        running.discard(process)
    return code


def session(leader):
    """The processes that a tool started, also those in groups of their own, such as the workers of datum."""
    found = []
    for path in Path("/proc").glob("[0-9]*/stat"):
        with contextlib.suppress(OSError, ValueError):
            # After the name, which can hold anything and is cut in the middle of a letter, come the state, the
            # parent, the group and the session.
            if int(path.read_text(encoding="latin-1").rpartition(")")[2].split()[3]) == leader:
                found.append(int(path.parent.name))
    return found


def end(processes):
    """End tools and what they started. They get SIGTERM first, to clean up."""
    for process in processes:
        with contextlib.suppress(ProcessLookupError, PermissionError):  # macOS says the second for a group of zombies
            os.killpg(process.pid, signal.SIGTERM)
    until = time.monotonic() + 3
    for process in processes:
        with contextlib.suppress(subprocess.TimeoutExpired):
            process.wait(max(until - time.monotonic(), 0))
    for process in processes:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(process.pid, signal.SIGKILL)
        for pid in session(process.pid):
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.kill(pid, signal.SIGKILL)
        process.wait()


class Reader:
    """The packages that read every format except STEP, installed when they are first needed."""
    lock, code = threading.Lock(), None if os.environ.get("GITHUB_ACTION_PATH") else 0

    def install(self, log):
        with self.lock:
            if self.code is None:
                # From the lockfile of the Action, outside the working tree of the pull request.
                self.code = run(["npm", "ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund"],
                                os.devnull, log, OTHER_LIMIT, SLOTS, SITE)
            return self.code


def compare(reader, i, attempt, old, new, slots, longest, log):
    report, text = RESULTS / f"{i}.{attempt}/report.json", RESULTS / f"{i}.{attempt}.md"
    report.parent.mkdir()
    if is_step(old, new):
        # The tool stops a little earlier by itself, to report the parts that are done.
        longest = min(STEP_LIMIT, longest)
        seconds = max(min(longest, deadline - time.time()), 0)
        code = run([os.environ["DATUM"], "git", "-time-limit", f"{int(seconds * 900)}ms", "-json-output", report,
                    "-fail-on", FAIL_ON, *commits(i), old, new], text, log, longest, slots)
    elif code := reader.install(log):
        return LATE if code == LATE else 2  # the other codes are answers of the comparison
    else:
        code = run(["node", SITE / "scripts/review.mjs", "--git", old, new, *commits(i), report], text, log, min(OTHER_LIMIT, longest), slots)
    if code in (65, 66, LATE):
        return code
    if code in (0, 1):
        try:
            load(report)
            return code
        except (OSError, ValueError) as error:  # a tool that breaks can end with 1 as well
            log.write(f"The result cannot be used: {error}\n".encode("utf-8", "replace"))
    log.seek(0)
    return MEMORY if NO_MEMORY.search(log.read()) else 2


def check_prints(i, old, new, log):
    code, attempt = results[i]
    if code not in (0, 1):
        return 2
    return run([os.environ["DATUM"], "reprint", "-report", RESULTS / f"{i}.{attempt}/report.json", "-stl", STL_DIR, *commits(i), old, new],
               RESULTS / f"{i}.reprint", log, STEP_LIMIT, SLOTS)


def finish(name, text):
    """Say that a result is there, in one move so that nobody reads half of it."""
    part = RESULTS / f"{name}.part"
    part.write_text(text)
    part.rename(RESULTS / f"{name}.done")


def keep(i, attempt, code, seconds):
    """Take the result of an attempt, unless an earlier one found something and this one did not."""
    if i in results and results[i][0] in (0, 1) and code not in (0, 1):
        return
    results[i] = (code, attempt)
    finish(i, f"{code} {attempt}")
    late = code == LATE
    if code in (0, 1):
        try:
            late = timed_out({"report": load(RESULTS / f"{i}.{attempt}/report.json")})
        except Exception as error:
            # The result counts all the same. It only gets no second try.
            print(f"Could not tell whether file {i + 1} was finished: {type(error).__name__}: {error}", file=sys.stderr)
    # The limits of its own are longer than this, so it was the limit of the review or of the first try.
    (cut.add if late and seconds < OTHER_LIMIT * 0.8 else cut.discard)(i)


def work(i, kind, slots, job, *args):
    """Do one job for a file, show what the tools said, and say that the result is there."""
    with open(RESULTS / f"{i}.{kind}.log", "w+b", buffering=0) as log:
        begin = time.monotonic()
        try:
            code = job(*args, log)
        except Exception as error:
            code = 2
            log.write(f"{type(error).__name__}: {error}\n".encode("utf-8", "replace"))
        log.seek(max(log.seek(0, os.SEEK_END) - 100_000, 0))
        said = log.read().replace(b"\r", b"")
    with turn:
        sys.stderr.buffer.write(said)
        sys.stderr.flush()
        if not stopping:
            if kind == "prints":
                finish(f"{i}.prints", str(code))
            else:
                keep(i, kind, code, time.monotonic() - begin)
        give_back(slots)


def wait_for_slots(paths):
    """Wait for the slots of a file and take them, so that the order stays. Return their number."""
    global free
    # A STEP pair has the machine for itself: it uses all processors, and its parts can need much memory.
    slots = SLOTS if is_step(*paths) else 1
    with turn:
        turn.wait_for(lambda: free >= slots)
        free -= slots
    return slots


def give_back(slots):
    global free
    with turn:
        free += slots
        turn.notify_all()


def start(*args):
    thread = threading.Thread(target=work, args=args)
    thread.start()
    threads.append(thread)


def join():
    for thread in threads:
        thread.join()


def found(i):
    """What the comment can say about a file of the example, as in tells(), or None when it cannot show the file."""
    code, attempt = results.get(i, (None, 0))
    record = {"report": load(RESULTS / f"{i}.{attempt}/report.json")} if code == 0 else {}
    return tells(record) if record and not timed_out(record) else None


def find_example(reader):
    """Compare files of earlier commits, the latest first, until one commit shows a change."""
    files = read_files()
    loaded = {}
    for example in examples:
        numbers = range(example["first"], example["first"] + example["count"])
        for i in numbers:
            _, old, new = files[i]
            sizes = (size(rev, path) for rev, path in zip(commits(i), (old, new)))
            needed = loaded | {pointer: length for length, pointer in sizes if pointer}
            if sum(needed.values()) > EXAMPLE_LFS:
                continue
            slots = wait_for_slots((old, new))
            # The comment has room for three.
            if [found(k) for k in numbers].count(2) >= 3 or threads and time.time() - STARTED > EXAMPLE_FILES:
                give_back(slots)
                break
            loaded = needed
            start(i, 1, slots, compare, reader, i, 1, old, new, slots, EXAMPLE_FILE)
        join()
        if any(found(i) == 2 for i in numbers):
            return
    # When there are only large files, one of them gets the time that is left.
    if cut and all(found(i) is None for i in results):
        _, old, new = files[min(cut)]
        slots = wait_for_slots((old, new))
        start(min(cut), 2, slots, compare, reader, min(cut), 2, old, new, slots, STEP_LIMIT)
        join()


def compare_all(reader):
    # A pair that select_files.py made has no score behind the R. It is a guess and comes after the others.
    files = sorted((status == "R", size(HEAD, new)[0], i, old, new) for i, (status, old, new) in enumerate(read_files()) if status not in ("A", "D"))
    for n, (*_, i, old, new) in enumerate(files, 1):
        slots = wait_for_slots((old, new))
        time_left = deadline - time.time()
        longest = STEP_LIMIT if n == len(files) else FIRST_TRY if time_left > 3 * FIRST_TRY else time_left / 2
        start(i, 1, slots, compare, reader, i, 1, old, new, slots, longest)
    join()
    for *_, i, old, new in files:
        # Only for a file that had less time than there is now.
        if i in cut and deadline - time.time() > FIRST_TRY:
            slots = wait_for_slots((old, new))
            start(i, 2, slots, compare, reader, i, 2, old, new, slots, STEP_LIMIT)
    join()
    # Loading the prints from a slow Git LFS store must not hold up a comparison.
    for *_, i, old, new in files if STL_DIR else ():
        if is_step(old, new):
            start(i, "prints", wait_for_slots((old, new)), check_prints, i, old, new)
    join()
    if cut:
        (RESULTS / "review-limit").touch()


def stop(number, _):
    """End everything when the run is cancelled. The results that are there stay."""
    global stopping
    stopping = True
    with turn:  # a tool that starts at this moment is in the list first
        processes = list(running)
    end(processes)
    os._exit(128 + number)


if __name__ == "__main__":
    shutil.rmtree(RESULTS, ignore_errors=True)  # a job can use the Action twice
    RESULTS.mkdir()
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        if signal.getsignal(number) != signal.SIG_IGN:  # nohup
            signal.signal(number, stop)
    os.environ["FAIL_ON"] = FAIL_ON  # review.mjs reads it from here
    # Node keeps what it compiled for the next file. The folder is gone with the machine.
    os.environ["NODE_COMPILE_CACHE"] = str(FOLDER / "datum-node-cache")
    # The tools can print a file name in an error, and a line that starts with :: is a command to GitHub.
    token = secrets.token_hex(16)
    print(f"::stop-commands::{token}", file=sys.stderr, flush=True)
    (find_example if setup else compare_all)(Reader())
    print(f"\n::{token}::", file=sys.stderr, flush=True)
    if "--report" in sys.argv:
        os.execv(sys.executable, [sys.executable, "-I", str(Path(__file__).with_name("results.py"))])
