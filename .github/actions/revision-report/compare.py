"""Compare the changed files, the smallest first and several at a time.

report.sh starts this with the commits in BASE and HEAD and the list of files in $RUNNER_TEMP/compair-files.
A file goes by its number in that list. Its result is there as soon as compair-json/NUMBER.done exists. That holds the
exit code and which attempt it is from: 0 or 1 with a report, 2 for an error, 65 for a file in a format that cannot be read,
66 for a damaged file, 124 when the time ran out and 137 when the memory did. The tool writes
compair-json/NUMBER.ATTEMPT/report.json and no other result.
Once all comparisons are done, compair-json/NUMBER.added.json says what an added file holds, if it could be read.
A file that fails, never ends or needs too much memory does not stop the others.
With a token in COMPAIR_COMMENT_TOKEN the comment on the pull request follows the results, see progress.py.
Only this program reads the repository. The tools get the two versions of a file in compair-work, and run there.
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
import progress
from result_file import load
from results import DEFAULT, FOLDER, PREVIEW, RESULTS, STARTED, TIME_LIMIT, WHY, is_step, read_files, tells, timed_out

WORK = FOLDER / "compair-work"
SITE = Path(__file__).resolve().parents[3] / "site"
# Seconds for one file. They are only there for a comparison that would never end.
STEP_LIMIT = 1800
OTHER_LIMIT = 600
# A file that takes longer than this while others wait is put aside and tried again after them.
FIRST_TRY = 180
LATE, MEMORY = 124, 137
NO_MEMORY = re.compile(rb"out of memory|allocation failed|cannot allocate|bad_alloc|MemoryError", re.I)
QUOTA = re.compile(rb"over its data quota|exceeded its LFS budget")
LFS = b"version https://git-lfs.github.com/spec/v1"  # the line can end as on Windows
POINTER = re.compile(rb"version https://git-lfs\..*size (\d+)\s*", re.S)

# The pull request that sets up the review gets an example from an earlier commit. The first comment must not wait
# long for it: a file gets this many seconds while others are left, and after so many no further file is tried.
EXAMPLE_FILE = 40
EXAMPLE_FILES = 90
# What an added file holds is only a help. All of them together get this many seconds, after everything else.
ADDED_FILES = 60
# Git LFS counts what it sends, so all files that are tried for one of these two may load this many bytes together.
OPTIONAL_LFS = 100_000_000

INTERVAL = 20  # seconds between two updates of the comment, at least
TOKEN = os.environ.pop("COMPAIR_COMMENT_TOKEN", "")  # the tools do not get it
news, over = threading.Event(), threading.Event()  # a file has a result, and all of them have one

setup = (FOLDER / "compair-setup.json").read_text(encoding="utf-8")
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


def launch(command, seconds, **options):
    """Run a command in a group of its own, which stop() ends. Return its exit code."""
    with turn:
        if stopping:
            return LATE
        process = subprocess.Popen(command, start_new_session=True, **options)
        running.add(process)
    try:
        code = process.wait(seconds)
    except subprocess.TimeoutExpired:
        code = LATE
    end([process])
    with turn:
        running.discard(process)
    return code


def run(command, output, log, seconds, slots, folder=None, given=os.devnull):
    """Run a tool with a limit of time, its share of the memory and files of at most 2 GB. Return its exit code."""
    seconds = min(seconds, deadline - time.time())
    if seconds < 1:
        return LATE
    limited = ["bash", "-c", 'ulimit -d "$0" -f 2000000; exec "$@"', str(MEMORY_KB * slots // SLOTS), *command]
    with open(given, "rb") as source, open(output, "wb") as out:
        return launch(limited, seconds, stdin=source, stdout=out, stderr=log, cwd=folder)


def session(leader):
    """The processes that a tool started, also those in groups of their own, such as the workers of compair."""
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


def say(log, reason):
    """Why a file was not compared. results.py reads the last of these lines."""
    log.write(f"The files could not be compared. {reason}\n".encode())


def take(rev, path, file, log, until, slots, which):
    """Copy one version of a file out of Git, and out of Git LFS when it is there. Return the exit code."""
    given = os.devnull
    for command in (["cat-file", "blob", f"{rev}:{path}"], ["lfs", "smudge"]):
        code = run(["git", *command], file, log, until - time.monotonic(), slots, given=given)
        if code:
            if command[0] != "lfs":
                say(log, f"Git could not read the {which} file.")
            else:
                log.seek(0)  # the reading ends where the next line goes
                quota = ", because the repository is over its data quota" if QUOTA.search(log.read()) else ""
                say(log, f"Git LFS could not load the {which} file{quota}.")
            return code
        with file.open("rb") as content:
            if content.read(len(LFS)) != LFS:
                return 0
        given = file.rename(file.parent.with_suffix(".lfs"))
    say(log, f"Git LFS gave a pointer instead of the {which} file.")
    return 2


@contextlib.contextmanager
def versions(i, name, old, new, log, until, slots):
    """Both versions of a file, under its own name, for as long as a tool needs them. Without them the code is not 0."""
    before, after = commits(i)
    base, head = files = [WORK / name / side / os.path.basename(path) for side, path in (("base", old), ("head", new))]
    try:
        for file in files:
            file.parent.mkdir(parents=True)
        yield take(before, old, base, log, until, slots, "old") or take(after, new, head, log, until, slots, "new"), base, head
    finally:
        shutil.rmtree(WORK / name, ignore_errors=True)  # only to have room for the next one


def compare(reader, i, attempt, old, new, slots, longest, log):
    name = f"{i}.{attempt}"
    report, text = RESULTS / name / "report.json", RESULTS / f"{name}.md"
    report.parent.mkdir()
    step = is_step(old, new)
    until = time.monotonic() + min(STEP_LIMIT if step else OTHER_LIMIT, longest)
    if not step and (code := reader.install(log)):
        say(log, "The tools that read this format could not be installed.")
        return LATE if code == LATE else 2  # the other codes are answers of the comparison
    with versions(i, name, old, new, log, until, slots) as (code, base, head):
        if code:
            return LATE if code == LATE else 2
        if any(path.stat().st_size > PREVIEW for path in (base, head)):
            (RESULTS / f"{i}.large").touch()
        longest = until - time.monotonic()
        if step:
            # The tool stops a little earlier by itself, to report the parts that are done.
            seconds = max(min(longest, deadline - time.time()), 0)
            command = [os.environ["COMPAIR"], "diff", "-time-limit", f"{int(seconds * 900)}ms", "-json-output", report,
                       "-fail-on", FAIL_ON, "-revisions", ",".join(commits(i)), base, head]
        else:
            command = ["node", SITE / "scripts/review.mjs", base, head, old, new, report]
        code = run(command, text, log, longest, slots, WORK / name)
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


def look_at(reader, i, path, slots, log):
    """Write what an added file holds to compair-json/NUMBER.added.json. The file is only there when all of it was read."""
    name = f"{i}.added"
    file, part = WORK / name / os.path.basename(path), RESULTS / f"{name}.part"
    try:
        file.parent.mkdir()
        code = reader.install(log) or take(HEAD, path, file, log, time.monotonic() + OTHER_LIMIT, slots, "new")
        code = code or run(["node", SITE / "scripts/added.mjs", file, path], part, log, OTHER_LIMIT, slots, WORK / name)
    finally:
        shutil.rmtree(WORK / name, ignore_errors=True)
    if code == 0:
        part.rename(RESULTS / f"{name}.json")
    return code


def check_prints(step_files, log):
    until = time.monotonic() + STEP_LIMIT
    # The STL files are taken out once for all STEP files.
    code = run([os.environ["COMPAIR"], "prints", "-stl", STL_DIR, "-out", WORK / "prints", BASE, HEAD], os.devnull, log, STEP_LIMIT, SLOTS)
    if code:
        return code
    with contextlib.ExitStack() as stack:
        manifest, compared, incomplete = [], [], {}
        last_err = 2
        for i, old, new in sorted(step_files, key=lambda item: item[0]):
            res_code, attempt = results.get(i, ("", 0))
            if res_code not in (0, 1):
                manifest.append({"name": new, "reason": WHY.get(str(res_code), "the comparison failed")})
                continue
            take_code, base, head = stack.enter_context(versions(i, f"{i}.prints", old, new, log, until, SLOTS))
            if take_code:
                last_err = LATE if take_code == LATE or last_err == LATE else 2
                reason = WHY[str(LATE)] if take_code == LATE else "could not load the STEP file"
                manifest.append({"id": str(i), "name": new, "reason": reason})
                incomplete[str(i)] = reason
                continue
            entry = {"id": str(i), "name": new, "report": str(RESULTS / f"{i}.{attempt}/report.json"), "base": str(base), "head": str(head)}
            manifest.append(entry)
            compared.append(entry)
        if not compared:
            return last_err
        if len(manifest) == 1:
            only = compared[0]
            return run([os.environ["COMPAIR"], "reprint", "-report", only["report"], "-prints", WORK / "prints", only["base"], only["head"]],
                       RESULTS / "reprint", log, until - time.monotonic(), SLOTS, Path(only["base"]).parents[1])
        manifest_path = WORK / "reprint-steps.json"
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        incomplete_out = WORK / "reprint-incomplete.json"
        reprint_code = run([os.environ["COMPAIR"], "reprint", "-prints", WORK / "prints", "-steps", manifest_path, "-incomplete-output", incomplete_out],
                           RESULTS / "reprint", log, until - time.monotonic(), SLOTS, WORK)
        if reprint_code == 0 and incomplete_out.is_file():
            try:
                more = json.loads(incomplete_out.read_text(encoding="utf-8"))
                if isinstance(more, dict):
                    incomplete.update({str(k): str(v) for k, v in more.items()})
            except (OSError, ValueError):
                pass
        if incomplete:
            (RESULTS / "prints-incomplete.json").write_text(json.dumps(incomplete), encoding="utf-8")
        return reprint_code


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
        if kind != "added":  # nothing failed when such a file cannot be read
            sys.stderr.buffer.write(said)
            sys.stderr.flush()
        if not stopping and kind != "added":
            if kind == "prints":
                finish("prints", str(code))
            else:
                keep(i, kind, code, time.monotonic() - begin)
                news.set()
        give_back(slots)


def wait_for_slots(paths, slots=0):
    """Wait for the slots of a file and take them, so that the order stays. Return their number."""
    global free
    # A STEP pair has the machine for itself: it uses all processors, and its parts can need much memory.
    slots = slots or (SLOTS if is_step(*paths) else 1)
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
            if sum(needed.values()) > OPTIONAL_LFS:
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
    step_files = [(i, old, new) for *_, i, old, new in files if is_step(old, new)]
    if STL_DIR and any(i in results and results[i][0] in (0, 1) for i, _, _ in step_files):
        start("all", "prints", wait_for_slots(step_files[0][1:]), check_prints, step_files)
    join()
    if cut:
        (RESULTS / "review-limit").touch()
    look_at_added(reader)


def look_at_added(reader):
    """Find out what the added files hold, the smallest first."""
    global deadline
    deadline = min(deadline - 5, time.time() + ADDED_FILES)  # results.py looks for exact copies within the same limit
    found, loaded = [], 0
    for i, (status, _, new) in enumerate(read_files()):
        if status == "A" and time.time() < deadline:
            length, pointer = size(HEAD, new)
            found.append((length, i, new, bool(pointer)))
    for length, i, new, in_lfs in sorted(found):
        loaded += length * in_lfs
        if loaded > OPTIONAL_LFS or time.time() > deadline:
            break
        slots = wait_for_slots((new,), 1)
        start(i, "added", slots, look_at, reader, i, new, slots)
    join()


def update_comment():
    try:
        progress.post(TOKEN, running=True, send=lambda command, env: launch(command, progress.SEND_SECONDS, env=env))
    except Exception as error:  # the review goes on, and its end posts the comment again
        print(f"Could not update the comment: {type(error).__name__}: {error}", file=sys.stderr)


def follow():
    """Update the comment when there is news, until the review is over."""
    update_comment()  # the comment of an earlier run says that the review started again
    if progress.KEPT.exists():  # there was one, so the next update waits as well
        over.wait(INTERVAL)
    while True:
        news.wait()
        news.clear()
        if over.is_set():
            return
        update_comment()
        over.wait(INTERVAL)


def stop(number, _):
    """End everything when the run is cancelled. The results that are there stay."""
    global stopping
    stopping = True
    with turn:  # a tool that starts at this moment is in the list first
        processes = list(running)
    end(processes)
    shutil.rmtree(WORK, ignore_errors=True)  # a runner of your own keeps its files
    os._exit(128 + number)


if __name__ == "__main__":
    for folder in (RESULTS, WORK):
        shutil.rmtree(folder, ignore_errors=True)  # a job can use the Action twice
        folder.mkdir()
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        if signal.getsignal(number) != signal.SIG_IGN:  # nohup
            signal.signal(number, stop)
    os.environ["FAIL_ON"] = FAIL_ON  # review.mjs reads it from here
    # Node keeps what it compiled for the next file. The folder is gone with the machine.
    os.environ["NODE_COMPILE_CACHE"] = str(FOLDER / "compair-node-cache")
    # The tools can print a file name in an error, and a line that starts with :: is a command to GitHub.
    token = secrets.token_hex(16)
    print(f"::stop-commands::{token}", file=sys.stderr, flush=True)
    follower = threading.Thread(target=follow, daemon=True)
    follower.start()
    (find_example if setup else compare_all)(Reader())
    over.set()
    news.set()
    follower.join()  # an update that is under way must not arrive after the final comment
    print(f"\n::{token}::", file=sys.stderr, flush=True)
    shutil.rmtree(WORK, ignore_errors=True)
    if "--report" in sys.argv:
        os.execv(sys.executable, [sys.executable, "-I", str(Path(__file__).with_name("results.py"))])
