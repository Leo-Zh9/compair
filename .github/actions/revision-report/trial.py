"""A trial of the review with the real tools on a machine of GitHub. This file never goes to main.

  trial.py make [small]   commits pairs of real files to this clone, and names the two commits as outputs.
                          Without "small" it runs the tests of the Action first, where the separate user is real
  trial.py check          reviews them as a user of its own and as the user of the job, and compares the reports
"""

import collections
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ["GITHUB_WORKSPACE"])
TEMP = Path(os.environ["RUNNER_TEMP"])
STRANGE = "a [1]; $(id) %n 'x' \"y\" ü"
DAMAGED = ["d-step-cut-50", "d-step-page", "d-step-noise", "d-iges-cut-50", "d-brep-cut-50", "d-stl-cut-50", "d-stl-page", "d-obj-cut-50", "d-3mf-cut-50", "d-glb-cut-50",
           "d-dae-cut-50", "d-dxf-cut-50", "d-urdf-cut-50", "h-3mf-bomb", "h-3mf-nan", "h-obj-index", "h-urdf-entities", "h-step-markup", "h-step-numbers", "h-glb-cycle"]
wrong = 0


def git(*args):
    return subprocess.run(["git", "-c", "user.name=Trial", "-c", "user.email=trial@example.invalid", *args], cwd=ROOT, check=True, stdout=subprocess.PIPE, text=True).stdout.strip()


def make(small):
    """Every pair becomes one path that has its old file in the first commit and its new one in the second."""
    pairs = {}
    if small:
        arm = ROOT / "site/public/examples"
        stl = (ROOT / "examples/bench-arm/mount.stl").read_bytes()
        pairs["trial/all/arm.urdf"] = ((arm / "arm-v1.urdf").read_bytes(), (arm / "arm-v2.urdf").read_bytes())
        pairs["trial/all/mount.stl"] = (stl, stl[:10] + b"X" + stl[11:])  # another name in its first line
    else:
        for script, out, options in (("made.py", TEMP / "made", ("--share", "0.1")), ("broken.py", TEMP / "broken", ())):
            subprocess.run([sys.executable, ROOT / "site/scripts/scorecard" / script, out, *options], check=True, stdout=subprocess.DEVNULL)
        def files(folder, pair):
            return tuple((TEMP / folder / pair[side]).read_bytes() for side in ("old", "new"))
        count = collections.Counter()
        for pair in json.loads((TEMP / "made/pairs.json").read_text()):
            kind = pair["new"].rpartition(".")[2]
            count[kind] += 1
            if count[kind] <= (8 if kind == "step" else 3):
                pairs[f"trial/all/{pair['id']}.{kind}"] = files("made", pair)
            elif count[kind] <= (11 if kind == "step" else 5):
                pairs[f"trial/lfs/{STRANGE} {pair['id']}.{kind}"] = files("made", pair)
        chosen = [path for path in pairs if path.startswith("trial/all/")]
        for path in [next(p for p in chosen if p.endswith("." + kind)) for kind in ("step", "stl", "3mf", "dxf", "urdf")]:
            pairs[path.replace("/all/", "/five/")] = pairs[path]
        for pair in json.loads((TEMP / "broken/pairs.json").read_text()):
            if pair["id"] in DAMAGED:
                pairs[f"trial/damaged/{pair['id']}.{pair['new'].rpartition('.')[2]}"] = files("broken", pair)
        for path in [p for p in pairs if p.endswith(".stl") and "/all/" in p]:
            pairs[path.replace("/all/", "/five/prints/")] = pairs[path]
        git("lfs", "install", "--local")
    commits = [git("rev-parse", "HEAD")]
    for side in (0, 1):
        for path, versions in pairs.items():
            file = ROOT / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(versions[side])
        if not small:
            (ROOT / "trial/lfs/.gitattributes").write_text("*.* filter=lfs diff=lfs merge=lfs -text\n.gitattributes -filter -diff -merge text\n")
        git("add", "-A", "trial")
        git("commit", "-qm", "Trial")
        commits.append(git("rev-parse", "HEAD"))
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        output.write(f"base={commits[1]}\nhead={commits[2]}\n")
    print(f"{len(pairs)} pairs")
    if not small:
        print(git("lfs", "ls-files").count("\n") + 1, "of them in Git LFS")


REAL = ("test_what_a_real_user_of_their_own_reaches", "test_the_limits_of_a_real_user_of_its_own",
        "test_a_cancelled_review_leaves_nothing_of_a_real_user", "test_a_real_user_ends_by_itself_when_the_review_was_killed")


def action_tests():
    """The tests of the Action as the check "action" runs them. Here the ones for a real separate user must run."""
    begin = time.monotonic()
    with open(TEMP / "action-tests.txt", "w+") as out:
        run = subprocess.Popen([sys.executable, "-m", "unittest", "-v", "--durations", "30", "test_comment", "test_plan"], cwd=HERE, stdout=out, stderr=subprocess.STDOUT)
        try:
            code = run.wait(480)
        except subprocess.TimeoutExpired:
            code = -1
            run.kill()
        out.seek(0)
        said = out.read()
    print(f"--- the tests of the Action, code {code}, {time.monotonic() - begin:.0f} s")
    for row in said.splitlines():
        if any(name in row for name in REAL) or " ... skipped" in row or re.match(r"(Ran |OK|FAILED|\d+\.\d+s )", row):
            print("      " + row)
    if code:
        print(said[said.find("======"):][-30000:] if "======" in said else said[-6000:])


def tests_done():
    said = (TEMP / "action-tests.txt").read_text() if (TEMP / "action-tests.txt").exists() else ""
    print("--- the tests of the Action")
    line("all of them pass", bool(re.search(r"^OK", said, re.M)), " ".join(re.findall(r"^(?:Ran .*|OK.*|FAILED.*)$", said, re.M)) or "not run")
    for name in REAL:
        line(f"{name} ran with systemd", bool(re.search(rf"^{name} .* ok$", said, re.M)))
    skipped = [row for row in said.splitlines() if " ... skipped" in row]
    line("no test was skipped", not skipped, "; ".join(skipped))


def line(what, good, found=""):
    global wrong
    wrong += not good
    print(f"{'ok   ' if good else 'WRONG'} | {what}" + (f" | {found}" if found != "" else ""), flush=True)


def environment(paths, stl="", separate=True, **more):
    """A folder for one review and its variables, which are those of action.yml."""
    folder = Path(tempfile.mkdtemp(prefix="trial-", dir=TEMP))
    env = dict(os.environ, RUNNER_TEMP=str(folder), GITHUB_OUTPUT=str(folder / "output"), GITHUB_STEP_SUMMARY=str(folder / "summary"), GITHUB_EVENT_PATH="",
               GITHUB_WORKFLOW_REF="", BASE=os.environ["TRIAL_BASE"], HEAD=os.environ["TRIAL_HEAD"], PATHS=paths, STL_DIR=stl, FAIL_ON="removed", DATUM_UNIT="mm",
               DATUM_THRESHOLD="0.15", DATUM_TIME_LIMIT="1500", DATUM=str(TEMP / "datum"), DATUM_GEOM=str(TEMP / "datum-venv/bin/datum-geom"),
               DATUM_CACHE=str(folder / "cache"), GITHUB_ACTION_PATH="", A_SECRET_OF_THE_JOB="1")
    if not separate:
        stub = folder / "bin/sudo"
        stub.parent.mkdir()
        stub.write_text("#!/bin/sh\nexit 1\n")
        stub.chmod(0o755)
        env |= dict(PATH=f"{stub.parent}{os.pathsep}{env['PATH']}", RUNNER_ENVIRONMENT="self-hosted")
    return folder, env | more


def review(*args, script=HERE / "report.sh", longest=300, **more):
    """Review as report.sh does. One that takes too long is ended, with what it started, and has the code -1."""
    folder, env = environment(*args, **more)
    begin = time.monotonic()
    with open(folder / "log", "w+b") as log:
        run = subprocess.Popen(["bash", script], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            code = run.wait(longest)
        except subprocess.TimeoutExpired:
            code = -1
            run.terminate()
            try:
                run.wait(30)
            except subprocess.TimeoutExpired:
                run.kill()
            subprocess.run("sudo systemctl kill --signal=KILL 'datum-*'", shell=True)
        log.seek(0)
        said = log.read().decode("utf-8", "replace")
    if code == -1:
        print(f"      a review did not end in {longest} s. The end of its log:\n{said[-3000:]}", flush=True)
    return folder, code, said, time.monotonic() - begin


def compare_both():
    for name, paths, stl in (("all formats", "trial/all", ""), ("Git LFS and strange names", "trial/lfs", ""), ("damaged and hostile files", "trial/damaged", ""),
                             ("five files with a list of prints", "trial/five :!trial/five/prints", "trial/five/prints")):
        print(f"--- {name}")
        seen = []
        for separate in (True, False):
            folder, code, log, seconds = review(paths, stl, separate)
            words = "The tools run as a user of their own." if separate else "::notice::The tools that read the files of the pull request run as the user of this job"
            line(f"{'separate user' if separate else 'user of the job'}: runs", code == 0 and words in log, f"code {code}, {seconds:.0f} s")
            if code or words not in log:
                print(log[-6000:])
                return
            files = json.loads((folder / "compair-report.json").read_text())["files"]
            states = collections.Counter(f"{f['headPath'].rpartition('.')[2]}: {f.get('reason') or f['state']}" for f in files)
            print("      " + "; ".join(f"{n} {state}" for state, n in sorted(states.items())))
            print("      changes:", collections.Counter(change["category"] for f in files for change in (f.get("report") or {}).get("changes") or []))
            seen.append(((folder / "compair-report.json").read_text(), (folder / "summary").read_text(), log))
            line("nothing left in datum-work", not (folder / "datum-work").exists())
        line("the same JSON report", seen[0][0] == seen[1][0], f"{len(seen[0][0])} characters")
        line("the same summary", seen[0][1] == seen[1][1], f"{len(seen[0][1])} characters")
        if seen[0][:2] != seen[1][:2]:
            print(seen[0][2][-3000:], "\n=====\n", seen[1][2][-3000:])


# Stands in for the exact check, in the middle of a real review.
INSIDE = '''#!/usr/bin/python3 -I
import json, os, socket, subprocess, sys
from pathlib import Path
about = json.loads(ABOUT)
report = sys.argv[sys.argv.index("-json-output") + 1]
base, head = sys.argv[-2:]
def answer(action, *values):
    try:
        found = action(*values)
        return "yes" if found is None else found
    except Exception as error:
        return "no, " + (os.strerror(error.errno) if isinstance(error, OSError) and error.errno else type(error).__name__)
def files(top, *without):
    found = [os.path.join(place, name) for place, _, names in os.walk(top) for name in names]
    found = [path for path in found if not path.startswith(without)]
    return f"yes, {len(found)}, such as {found[0]}" if found else "no, not one file"
def read(path):
    Path(path).read_bytes()
def write(path):
    Path(path).write_text("x")
def connect(host, port):
    socket.create_connection((host, port), 5).close()
def start(*command):
    code = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, timeout=30).returncode
    return f"no, exit code {code}" if code else None
def others():
    seen = 0
    for path in Path("/proc").glob("[0-9]*"):
        try:
            seen += path.stat().st_uid != os.getuid()
        except OSError:
            pass
    return f"yes, {seen}" if seen else "no"
folder = str(Path(report).parent)
given = tuple(about["given"]) + (folder,)
seen = {
    "user": os.getuid(),
    "variables": sorted(os.environ),
    "files of the repository": files(about["workspace"], *given),
    "files of the runner": files(about["home"], *given),
    "files of the review, other than its own": files(about["temp"], *given),
    "login of the checkout": answer(read, about["workspace"] + "/.git/config"),
    "the event of the run": answer(read, about["event"]) if about["event"] else "no, there is none",
    "sudo": answer(start, "sudo", "-n", "true"),
    "a public address": answer(connect, about["address"], 443),
    "a public name": answer(lambda: socket.getaddrinfo("github.com", 443) and None),
    "169.254.169.254": answer(connect, "169.254.169.254", 80),
    "Docker": answer(lambda: socket.socket(socket.AF_UNIX).connect("/run/docker.sock")),
    "change the tools": answer(write, about["given"][0] + "/x"),
    "write to /usr": answer(write, "/usr/local/bin/x"),
    "processes of others": answer(others),
    "its two files": [Path(base).read_bytes()[:12].decode(), Path(head).read_bytes()[:12].decode()],
    "its cache": answer(write, os.environ["DATUM_CACHE"] + "/x"),
    "a temporary folder": answer(write, "/tmp/x"),
    "shared memory of its own": answer(write, "/dev/shm/datum-trial"),
    "what is in /": " ".join(sorted(os.listdir("/"))),
    "what is in /etc": " ".join(sorted(os.listdir("/etc")))[:300],
    "what is in /dev/shm": " ".join(sorted(os.listdir("/dev/shm")))[:300],
    "the count of its memory": answer(lambda: Path("/sys/fs/cgroup" + Path("/proc/self/cgroup").read_text().strip().rpartition(":")[2] + "/memory.events").read_text().split()),
    "Node.js": answer(start, "node", "--version"),
    "the geometry program": answer(start, os.environ["DATUM_GEOM"], "version"),
}
print("SEEN " + json.dumps(seen))
Path(report).write_text("{}")
'''


def look_from_inside():
    import socket
    print("--- what a tool can reach during a review")
    config = json.dumps({"workspace": str(ROOT), "home": str(Path.home()), "temp": str(TEMP), "event": os.environ.get("GITHUB_EVENT_PATH", ""),
                         "address": socket.gethostbyname("github.com"), "given": [str(ROOT / "site"), str(HERE / "start_tool.sh"), str(TEMP / "inside"), str(TEMP / "datum-venv")]})
    tool = TEMP / "inside"
    tool.write_text(INSIDE.replace("ABOUT", repr(config)))
    tool.chmod(0o755)
    seen = {}
    for separate in (True, False):
        folder, code, log, _ = review("trial/five/*.step", "", separate, DATUM=str(tool))
        text = "".join(path.read_text(errors="replace") for path in (folder / "datum-json").glob("*.md"))
        found = re.search(r"^SEEN (.*)$", text, re.M)
        if code or not found:
            line("look from inside", False, f"code {code}")
            print(text[-2000:], log[-4000:])
            return
        seen[separate] = json.loads(found[1])
        seen[separate]["left in the shared memory of the machine"] = Path("/dev/shm/datum-trial").exists()
        subprocess.run(["sudo", "rm", "-f", "/dev/shm/datum-trial"])
        shutil.rmtree(folder, ignore_errors=True)
    inside, before = seen[True], seen[False]
    line("user", inside["user"] not in (0, os.getuid()), f"{inside['user']} | user of the job: {before['user']}")
    for key in inside:
        if key in ("user", "variables", "its two files", "left in the shared memory of the machine"):
            continue
        if key.startswith(("what is in", "the count")):
            print(f"      {key}: {inside[key]} | user of the job: {before[key]}")
            continue
        wanted = "yes" if key in ("its cache", "a temporary folder", "Node.js", "the geometry program", "shared memory of its own") else "no"
        line(f"{key}, expected: {wanted}", str(inside[key]).startswith(wanted), f"{inside[key]} | user of the job: {before[key]}")
    line("a file in its shared memory is not in that of the machine", inside["left in the shared memory of the machine"] is False,
         f"{inside['left in the shared memory of the machine']} | user of the job: {before['left in the shared memory of the machine']}")
    line("it sees nothing in the shared memory of the machine", inside["what is in /dev/shm"] == "datum-trial" and before["what is in /dev/shm"] != "datum-trial",
         f"{inside['what is in /dev/shm']} | user of the job: {before['what is in /dev/shm']}")
    line("its two files, expected: yes", all(text.startswith("ISO-10303-21") for text in inside["its two files"]))
    line("no variable of the job", not any(re.search("SECRET|TOKEN|GITHUB|ACTIONS|RUNNER", name) for name in inside["variables"]), " ".join(inside["variables"]))
    line("the check sees such variables otherwise", "A_SECRET_OF_THE_JOB" in before["variables"])


def ends():
    print("--- how it ends")
    folder, code, log, _ = review("trial/five/*.step", "", False, RUNNER_ENVIRONMENT="github-hosted")
    error = re.search(r"^::error::(.*)$", log, re.M)
    line("a machine of GitHub where it does not start stops the review", code != 0 and bool(error) and not (folder / "summary").exists(), f"code {code}, {error and error[1]}")
    tool = TEMP / "hang"
    tool.write_text("#!/bin/bash\ntrap '' TERM\nsetsid sleep 1000 &\nsleep 1000\n")
    tool.chmod(0o755)
    folder, env = environment("trial/five/*.step", DATUM=str(tool))
    run = subprocess.Popen(["bash", HERE / "report.sh"], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    def left():
        return subprocess.run(["pgrep", "-fc", "sleep 1000"], stdout=subprocess.PIPE, text=True).stdout.strip()
    begin = time.monotonic()
    while left() != "2" and time.monotonic() - begin < 60:
        time.sleep(0.2)
    started = left()
    begin = time.monotonic()
    run.send_signal(signal.SIGTERM)
    code = run.wait(60)
    line("a cancelled run leaves nothing", started == "2" and left() == "0" and not (folder / "datum-work").exists(),
         f"{started} started, {left()} left, code {code}, {time.monotonic() - begin:.1f} s")
    folder, code, log, seconds = review("trial/five/*.step", DATUM=str(tool), DATUM_TIME_LIMIT="20")
    file = json.loads((folder / "compair-report.json").read_text())["files"][0]
    line("a tool that never ends", file.get("reason") == "ran out of time" and left() == "0", f"{file.get('reason')}, {left()} left, {seconds:.0f} s")
    units = subprocess.run(["systemctl", "list-units", "--all", "--plain", "--no-legend", "datum-*"], stdout=subprocess.PIPE, text=True).stdout.splitlines()
    line("no unit left on the machine", not units, len(units))


def states(folder):
    files = json.loads((folder / "compair-report.json").read_text())["files"]
    return [f"{f['headPath'].rpartition('/')[2]}: {f.get('reason') or f['state']}" for f in files]


def left(pattern):
    return subprocess.run(["pgrep", "-fc", pattern], stdout=subprocess.PIPE, text=True).stdout.strip()


def units():
    return subprocess.run(["systemctl", "list-units", "--all", "--plain", "--no-legend", "datum-*"], stdout=subprocess.PIPE, text=True).stdout.splitlines()


def free():
    return shutil.disk_usage(TEMP).free // 1_000_000


def fills_the_disk():
    print("--- a tool that writes 3 GB")
    tool = TEMP / "writes"
    first = sorted(path.rpartition("/")[2] for path in git("ls-files", "trial/all").splitlines() if path.endswith(".step"))[0]
    # One file writes 1 GB into its folder, its cache and its temporary folder, and gives no result.
    tool.write_text("""#!/bin/bash
report=$5
if [[ "$1" == diff && "${!#}" == */FIRST ]]; then
  mkdir -p "$DATUM_CACHE"
  for place in "$PWD" "$DATUM_CACHE" /tmp; do dd if=/dev/zero of="$place/large" bs=1M count=1000 status=none || echo "could not write to $place"; done
  echo "wrote $(du -cm "$PWD/large" "$DATUM_CACHE/large" /tmp/large | tail -1)"
  exit 3
fi
echo '{}' > "$report"
""".replace("FIRST", first))
    tool.chmod(0o755)
    before = free()
    for separate in (True, False):
        folder, code, log, seconds = review("trial/all/*.step", "", separate, DATUM=str(tool))
        found = states(folder)
        failed = [state for state in found if not state.endswith(": analyzed")]
        wrote = re.findall(r"^(wrote .*|could not write.*)$", "".join(path.read_text(errors="replace") for path in (folder / "datum-json").glob("*.md")), re.M)
        line(f"{'separate user' if separate else 'user of the job'}: the others have their results and the report is whole",
             code == 0 and len(failed) <= 1 and len(found) - len(failed) >= 7 and (folder / "summary").stat().st_size > 0 and any(re.match(r"wrote 300\d\s", row) for row in wrote),
             f"code {code}, {seconds:.0f} s, {len(found) - len(failed)} analyzed, {failed}, {wrote}")
        shutil.rmtree(folder, ignore_errors=True)
        if not separate:
            Path("/tmp/large").unlink(missing_ok=True)  # the user of the job writes to the temporary folder of the machine
        line("nothing left of it", not (folder / "datum-work").exists() and abs(before - free()) < 300, f"{before - free()} MB less than before")
    private = subprocess.run("sudo sh -c 'ls -d /tmp/systemd-private-*datum* /var/tmp/systemd-private-*datum* 2> /dev/null'", shell=True, stdout=subprocess.PIPE, text=True).stdout.split()
    line("no temporary folder of a tool left", not private, private)


def too_little_memory():
    """The real tools with less memory than they need. The limit of one process and that of all of them are the same number."""
    print("--- the real tools with too little memory")
    low = ROOT / ".github/actions/revision-report-low"
    for kb in (150_000, 300_000):
        shutil.rmtree(low, ignore_errors=True)
        shutil.copytree(HERE, low)
        text = (low / "compare.py").read_text()
        (low / "compare.py").write_text(re.sub(r"\nMEMORY_KB = .*", f"\nMEMORY_KB = {kb}", text, count=1))
        seen = {}
        for separate in (True, False):
            folder, code, said, seconds = review("trial/five :!trial/five/prints", "", separate, script=low / "report.sh", longest=70, DATUM_TIME_LIMIT="30")
            seen[separate] = states(folder) if (folder / "compair-report.json").exists() else [f"code {code}"]
            print(f"      {kb} kB, {'separate user' if separate else 'user of the job'}, {seconds:.0f} s: {seen[separate]}", flush=True)
            print("        " + " / ".join(dict.fromkeys(row[:160] for row in said.splitlines() if re.search("memory|alloc|Killed|killed|signal", row, re.I)))[:1500])
            line("nothing left in datum-work", not (folder / "datum-work").exists())
            shutil.rmtree(folder, ignore_errors=True)
        line(f"{kb} kB: as a separate user every file has the result of the user of the job, or needed too much memory",
             len(seen[True]) == len(seen[False]) and all(own == job or own.endswith(": needed too much memory") for own, job in zip(seen[True], seen[False])))
    shutil.rmtree(low, ignore_errors=True)
    line("no unit left on the machine", not units(), len(units()))


def many_processes():
    print("--- a tool that starts 2,000 processes and one that leaves its group")
    tool = TEMP / "many"
    tool.write_text("""#!/bin/bash
(setsid sleep 1001 &)
python3 -c 'import subprocess
started = []
try:
    for _ in range(2000): started.append(subprocess.Popen(["sleep", "1002"]))
except OSError as error:
    print("no more:", error)
print(len(started), "started")'
echo '{}' > "$5"
""")
    tool.chmod(0o755)
    folder, code, log, seconds = review("trial/five/*.step", DATUM=str(tool))
    started = re.findall(r"^(\d+ started|no more: .*)$", "".join(path.read_text(errors="replace") for path in (folder / "datum-json").glob("*.md")), re.M)
    line("gone afterwards", code == 0 and states(folder)[0].endswith(": analyzed") and left("sleep 100[12]") == "0" and not units(),
         f"code {code}, {seconds:.0f} s, {started}, {left('sleep 100[12]')} processes and {len(units())} units left, {states(folder)}")
    subprocess.run(["sudo", "pkill", "-f", "sleep 100[12]"])


REACHES, LIMITS, CANCELLED, KILLED = REAL
# What is taken away, the file, its text, what comes in its place, and the test that has to fail then.
TAKEN_AWAY = (
    ("the right of the user to run the stand-in tool", "test_plan.py", "path.chmod(0o755)", "path.chmod(0o700)", REACHES),
    ("the user of its own", "own_user.py", '"DynamicUser=yes", ', "", REACHES),
    ("the network of its own", "own_user.py", '"PrivateNetwork=yes", ', "", REACHES),
    ("the root folder of its own", "own_user.py", 'f"RootDirectory={root}", ', "", REACHES),
    # PrivateTmp cannot be taken away alone: DynamicUser brings it along.
    ("the shared memory of its own", "own_user.py", '    "TemporaryFileSystem=/dev/shm:mode=1777",\n', "", REACHES),
    ("the choice of variables", "compare.py", "{key: os.environ[key] for key in own_user.VARIABLES if key in os.environ}", "dict(os.environ)", REACHES),
    ("removing what it left", "compare.py", "        subprocess.run(command)\n", "        pass\n", REACHES),
    ("the limit of memory for all its processes", "own_user.py", 'f"MemoryMax={memory_kb}K", ', "", LIMITS),
    ("the limit of processes", "own_user.py", '"TasksMax=1024", ', "", LIMITS),
    ("the limit of time of its own", "own_user.py", 'f"RuntimeMaxSec={seconds}", ', "", KILLED),
    ("ending it when the review is cancelled", "own_user.py", 'return ["sudo", "-n", "systemctl", "kill", "--signal=KILL", unit]', 'return ["true"]', CANCELLED),
)


def taken_away():
    """Every property of the separate user has a test that fails without it. Shown with copies of the Action that lack one."""
    print("--- the tests, with one property taken away each time")
    top = TEMP / "taken-away"
    copy = top / ".github/actions/revision-report"

    def tests(*names):
        try:
            run = subprocess.run([sys.executable, "-m", "unittest", *(f"test_plan.SelectionTest.{name}" for name in names)], cwd=copy,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=240)
        except subprocess.TimeoutExpired:
            return None, "did not end in 240 s"
        why = re.findall(r"^(?:\w+\.)*\w*(?:Error|Expired|Exception)\b.*$", run.stdout, re.M)
        return run.returncode, (why[-1][:260] if why else run.stdout.strip().splitlines()[-1])

    for what, name, old, new, test in ((None, None, None, None, None), *TAKEN_AWAY):
        shutil.rmtree(top, ignore_errors=True)
        shutil.copytree(HERE, copy)
        (top / "site").mkdir()
        if what is None:
            code, said = tests(*REAL)
            line("a copy of the Action passes the four tests", code == 0, said)
            continue
        text = (copy / name).read_text()
        if text.count(old) != 1:
            line(f"without {what}", False, f"{name} has the text {text.count(old)} times")
            continue
        (copy / name).write_text(text.replace(old, new))
        code, said = tests(test)
        line(f"without {what}, {test} fails", code == 1, said)
        subprocess.run("sudo systemctl kill --signal=KILL 'datum-*' 2> /dev/null; sudo pkill -f '^sleep 30[0-9]$'", shell=True)
    shutil.rmtree(top, ignore_errors=True)
    line("no unit left on the machine", not units(), len(units()))


def too_long(*_):
    print("\nThe trial took too long and was ended here.", flush=True)
    subprocess.run("sudo systemctl kill --signal=KILL 'datum-*'", shell=True)
    os._exit(1)


sys.stdout.reconfigure(line_buffering=True)
if sys.argv[1] == "make":
    if "small" not in sys.argv:
        action_tests()
    make("small" in sys.argv)
else:
    signal.signal(signal.SIGALRM, too_long)
    signal.alarm(20 * 60)
    tests_done()
    compare_both()
    look_from_inside()
    ends()
    fills_the_disk()
    many_processes()
    taken_away()
    too_little_memory()
    print(f"\n{wrong} WRONG" if wrong else "\nEverything as expected.")
    sys.exit(wrong > 0)
