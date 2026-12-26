"""Compare the changed files, the smallest first and several at a time.

report.sh starts this with the commits in BASE and HEAD and the list of files in $RUNNER_TEMP/datum-files.
A file goes by its number in that list. Its result is there as soon as datum-json/NUMBER.done exists. That holds the
exit code and which attempt it is from: 0 or 1 with a report, 2 for an error, 65 for a file in a format that cannot be read,
66 for a damaged file, 124 when the time ran out and 137 when the memory did, and the word "lost" when the result was
there and could not be written here, which no tool can give as its code. The tool writes
datum-json/NUMBER.ATTEMPT/report.json and no other result.
A file that fails, never ends or needs too much memory does not stop the others.
Only this program reads the repository. The tools get the two versions of a file in datum-work, and run there as a
user of their own when the machine can do that. See own_user.py.
"""

import contextlib
import itertools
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
import own_user
from result_file import load, read
from results import DEFAULT, FOLDER, PREVIEW, RESULTS, STARTED, TIME_LIMIT, is_step, read_files, tells, timed_out

WORK = FOLDER / "datum-work"
SITE = Path(__file__).resolve().parents[3] / "site"
# Seconds for one file. They are only there for a comparison that would never end.
STEP_LIMIT = 1800
OTHER_LIMIT = 600
# A file that takes longer than this while others wait is put aside and tried again after them.
FIRST_TRY = 180
# Asking Git for the size of a file. It only takes long when a server has to be asked and does not answer.
GIT_LIMIT = 20
# A tool that runs as a user of its own ends by itself so many seconds after the time that it has here.
LONGER = 10
LATE, MEMORY, NOT_WRITTEN = 124, 137, "lost"
CONTAINER = ("/.dockerenv", "/run/.containerenv")  # one of these is there in a container
NO_MEMORY = re.compile(rb"out of memory|allocation failed|cannot allocate|bad_alloc|MemoryError", re.I)
LFS = b"version https://git-lfs.github.com/spec/v1"  # the line can end as on Windows
POINTER = re.compile(rb"version https://git-lfs\..*size (\d+)\s*", re.S)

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
running = {}  # the tools, each with its unit when it runs as a user of its own
separate = False  # whether they do
units = itertools.count(1)
threads = []
results = {}  # the exit code and the attempt of each file that has a result
cut = set()  # files that ran out of time, or a part of them did, and that can have more
prints = None  # the exit code of taking the STL files out of the repository
stopping = False
git_answers = True
lost = set()  # the results that could not be written


def commits(i):
    """The two commits to compare for a file."""
    for example in examples:
        if i < example["first"] + example["count"]:
            return example["base"], example["head"]
    return BASE, HEAD


def size(rev, path):
    """The bytes of a file, and its pointer when it is in Git LFS. The pointer names the size.
    When Git does not answer, this and all later sizes are not known, and such files come last."""
    global git_answers
    def git(*args):
        return subprocess.run(["git", "cat-file", *args, f"{rev}:{path}"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=GIT_LIMIT).stdout
    if not git_answers:
        return float("inf"), None
    try:
        length = int(git("-s") or 0)  # nothing when it is not a file, which the comparison reports
        pointer = POINTER.fullmatch(git("blob")) if 0 < length < 1024 else None
    except subprocess.TimeoutExpired:
        print("Git did not say in time how large the files are.", file=sys.stderr, flush=True)
        git_answers = False
        return float("inf"), None
    return (int(pointer[1]), pointer[0]) if pointer else (length, None)


def run(command, output, log, seconds, slots, folder=None, given=os.devnull, unit=None):
    """Run a tool with a limit of time, its share of the memory and files of at most 2 GB. Return its exit code."""
    seconds = min(seconds, deadline - time.time())
    if seconds < 1:
        return LATE
    # A unit has its own limits.
    limited = command if unit else ["bash", "-c", 'ulimit -d "$0" -f 2000000; exec "$@"', str(MEMORY_KB * slots // SLOTS), *command]
    with open(given, "rb") as source, open(output, "wb") as out, turn:
        if stopping:
            return LATE
        process = subprocess.Popen(limited, stdin=source, stdout=out, stderr=log, cwd=folder, start_new_session=True)
        running[process] = unit
    try:
        code = process.wait(seconds)
    except subprocess.TimeoutExpired:
        code = LATE
    end([process])
    with turn:
        del running[process]
    return code


def run_tool(i, name, command, readable, output, log, seconds, slots):
    """Run a program that reads the files of the pull request, in the folder datum-work/NAME."""
    folder = WORK / name
    if not separate:
        return run(command, output, log, seconds, slots, folder)
    # What it worked out for this file is there for its next run, and for no other file.
    cache = WORK / "cache" / str(i)
    cache.mkdir(parents=True, exist_ok=True)
    for path in (folder, cache):
        path.chmod(0o777)
    variables = {key: os.environ[key] for key in own_user.VARIABLES if key in os.environ} | {"HOME": "/tmp", "LANG": "C.UTF-8", "DATUM_CACHE": cache}
    given = WORK / f"{name}.command"
    given.write_bytes(own_user.data(command, variables))
    unit = f"datum-{os.getpid()}-{next(units)}"
    # The limit of time is there twice, for the case that this program is killed.
    start = own_user.command(unit, f"datum-{os.getpid()}-{i}", WORK / "root", [folder, cache], [*programs(), *readable],
                             MEMORY_KB * slots // SLOTS, int(max(min(seconds, deadline - time.time()), 0)) + LONGER)
    return run(start, output, log, seconds, slots, given=given, unit=unit)


def programs():
    """The tools and what they need, as far as it is not in /usr."""
    found = [SITE, "-" + os.environ.get("DATUM", "/usr")]
    # Node.js is one file. Where it is installed says nothing about the folders around it.
    if node := shutil.which("node"):
        found += dict.fromkeys((node, str(Path(node).resolve())))
    if geom := os.environ.get("DATUM_GEOM"):
        # Python needs the folder with its bin and lib, and that of the Python it was made from.
        environment = Path(geom).parents[1]
        found += [f"-{environment}", f"-{(environment / 'bin/python').resolve().parents[1]}"]
    return [path for path in found if Path("/usr") not in (Path(str(path).removeprefix("-")), *Path(str(path).removeprefix("-")).parents)]


def too_much(paths):
    """Why the tools must not read all of these, or nothing. A folder that is a program and nothing else is fine. One that
    holds the repository, the files of the job or a home is not, and neither is a whole folder of the machine such as /opt."""
    kept = [Path(place).resolve() for place in (Path.cwd(), FOLDER, Path.home(), os.environ.get("GITHUB_WORKSPACE")) if place]
    for path in (Path(str(path).removeprefix("-")).resolve() for path in paths):
        if len(path.parts) < 3 or any(path in (place, *place.parents) for place in kept):
            return f"they would read all of {path}, which holds more than a program"
    return ""


def clear():
    """Remove the files of the review. What the tools made as other users needs sudo."""
    # A tool can take away the right to look into a folder that it made.
    for place, folders, _ in os.walk(WORK):
        for folder in folders:
            with contextlib.suppress(OSError):
                if not os.path.islink(path := os.path.join(place, folder)):
                    os.chmod(path, 0o700)
    shutil.rmtree(WORK, ignore_errors=True)
    if WORK.exists() and (command := own_user.remove(WORK)):
        subprocess.run(command)
    if WORK.exists():
        print(f"Could not remove {WORK}.", file=sys.stderr, flush=True)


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
        # systemd ends the tools that it started. One that is only just starting has no unit yet.
        until = time.monotonic() + 5
        while running.get(process) and process.poll() is None and time.monotonic() < until:
            subprocess.run(own_user.stop(running[process]), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            with contextlib.suppress(subprocess.TimeoutExpired):
                process.wait(0.2)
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


def take(rev, path, file, log, until, slots):
    """Copy one version of a file out of Git, and out of Git LFS when it is there. Return the exit code."""
    given = os.devnull
    for command in (["cat-file", "blob", f"{rev}:{path}"], ["lfs", "smudge"]):
        code = run(["git", *command], file, log, until - time.monotonic(), slots, given=given)
        if code:
            return code
        with file.open("rb") as content:
            if content.read(len(LFS)) != LFS:
                return 0
        given = file.rename(file.parent.with_suffix(".lfs"))
    log.write(b"Git LFS gave a pointer instead of the file.\n")
    return 2


@contextlib.contextmanager
def versions(i, name, old, new, log, until, slots):
    """Both versions of a file, under its own name, for as long as a tool needs them. Without them the code is not 0."""
    before, after = commits(i)
    base, head = files = [WORK / name / side / os.path.basename(path) for side, path in (("base", old), ("head", new))]
    try:
        for file in files:
            file.parent.mkdir(parents=True)
        yield take(before, old, base, log, until, slots) or take(after, new, head, log, until, slots), base, head
    finally:
        shutil.rmtree(WORK / name, ignore_errors=True)  # only to have room for the next one


def compare(reader, i, attempt, old, new, slots, longest, log):
    name = f"{i}.{attempt}"
    report, text, made = RESULTS / name / "report.json", RESULTS / f"{name}.md", WORK / name / "report.json"
    report.parent.mkdir()
    step = is_step(old, new)
    until = time.monotonic() + min(STEP_LIMIT if step else OTHER_LIMIT, longest)
    if not step and (code := reader.install(log)):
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
            command = [os.environ["DATUM"], "diff", "-time-limit", f"{int(seconds * 900)}ms", "-json-output", made,
                       "-fail-on", FAIL_ON, "-revisions", ",".join(commits(i)), base, head]
        else:
            command = ["node", SITE / "scripts/review.mjs", base, head, old, new, made]
        code = run_tool(i, name, command, (), text, log, longest, slots)
        if code in (0, 1):
            result = None
            try:
                result = read(made)
                report.write_bytes(result)
                load(report)
                return code
            except (OSError, ValueError) as error:  # a tool that breaks can end with 1 as well
                if result is not None and isinstance(error, OSError):
                    # The tool gave a result. It is the copy here that failed, as on a full disk, where the log of the
                    # file has no room either.
                    with turn:
                        print(f"The result could not be written: {error}", file=sys.stderr, flush=True)
                    return NOT_WRITTEN
                log.write(f"The result cannot be used: {error}\n".encode("utf-8", "replace"))
    if code in (65, 66, LATE):
        return code
    log.seek(0)
    return MEMORY if code == MEMORY or NO_MEMORY.search(log.read()) else 2


def check_prints(i, old, new, log):
    global prints
    code, attempt = results[i]
    if code not in (0, 1):
        return 2
    until = time.monotonic() + STEP_LIMIT
    # The STL files are taken out and measured once for all STEP files. These are checked one after the other.
    datum, stl, measured = os.environ["DATUM"], WORK / "stl", WORK / "measured.json"
    if prints is None:
        prints = run([datum, "prints", "-stl", STL_DIR, "-out", stl, BASE, HEAD], os.devnull, log, STEP_LIMIT, SLOTS)
        if not prints:
            (WORK / "prints").mkdir()
            prints = run_tool("prints", "prints", [datum, "measure", stl], (stl,), measured, log, STEP_LIMIT, SLOTS)
    if prints:
        return prints
    report = RESULTS / f"{i}.{attempt}/report.json"
    with versions(i, f"{i}.prints", old, new, log, until, SLOTS) as (code, base, head):
        return code or run_tool(i, f"{i}.prints", [datum, "reprint", "-report", report, "-prints", measured, base, head], (report, measured),
                                RESULTS / f"{i}.reprint", log, until - time.monotonic(), SLOTS)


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
    try:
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
    except OSError as error:
        # A full disk, for one. The file has no result then, and the others still get their turn.
        print(f"Could not keep the result of file {i + 1}: {error}", file=sys.stderr, flush=True)
        lost.add(f"{i}.prints" if kind == "prints" else str(i))
    finally:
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
    clear()  # a runner of your own keeps its files
    os._exit(128 + number)


def choose_user():
    """Find out whether the tools can run as a user of their own, and say it. GitHub's own Linux machines have to do it."""
    global separate
    (WORK / "root").mkdir()
    (WORK / "try").mkdir()
    if sys.platform != "linux":
        reason = "this is not Linux"
    else:
        node = shutil.which("node") if any(status not in ("A", "D") and not is_step(old, new) for status, old, new in read_files()) else None
        reason = too_much(programs()) or own_user.why_not(WORK / "root", WORK / "try", programs(), node)
    separate = not reason
    if separate:
        print("The tools run as a user of their own.", file=sys.stderr, flush=True)
        return
    # In a job with "container:" there is no systemd.
    inside = any(Path(mark).exists() for mark in CONTAINER)
    reason = re.sub(r"[\r\n]", " ", reason).replace("::", ": :")
    if sys.platform == "linux" and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted" and not inside:
        clear()
        sys.exit(f"::error::Nothing was compared, because the tools could not start as a user of their own: {reason}. Run the job again. "
                 "If that does not help, use the newest version of this Action, or report it at https://github.com/Leo-Zh9/compair/issues.")
    # On the page of the run, where somebody reads it.
    print("::notice::The tools that read the files of the pull request run as the user of this job, and can reach what the job can reach. "
          f"A user of their own, without the repository and the network, needs Linux with systemd, and sudo without a password. Here: {reason}.",
          file=sys.stderr, flush=True)


if __name__ == "__main__":
    shutil.rmtree(RESULTS, ignore_errors=True)  # a job can use the Action twice
    clear()
    for folder in (RESULTS, WORK):
        folder.mkdir(mode=0o700)
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        if signal.getsignal(number) != signal.SIG_IGN:  # nohup
            signal.signal(number, stop)
    os.environ["FAIL_ON"] = FAIL_ON  # review.mjs reads it from here
    seconds = round(deadline - STARTED) if deadline < float("inf") else 0
    print(f"{os.cpu_count()} processors, {MEMORY_KB / 800_000:.1f} GB of memory. Up to {SLOTS} file{'s' * (SLOTS > 1)} at a time. "
          + (f"Time limit: {seconds} seconds." if seconds else "No time limit."), file=sys.stderr, flush=True)
    # The tools can print a file name in an error, and a line that starts with :: is a command to GitHub.
    token = secrets.token_hex(16)
    if any(status not in ("A", "D") for status, *_ in read_files()):
        choose_user()
    print(f"::stop-commands::{token}", file=sys.stderr, flush=True)
    (find_example if setup else compare_all)(Reader())
    print(f"\n::{token}::", file=sys.stderr, flush=True)
    clear()
    if "--report" in sys.argv:
        os.environ["DATUM_NOT_KEPT"] = " ".join(sorted(lost))  # nothing on the disk could say it
        os.execv(sys.executable, [sys.executable, "-I", str(Path(__file__).with_name("results.py"))])
