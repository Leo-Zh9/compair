"""Print what a tool that own_user.py starts can and cannot do on this machine, next to the runner's own user.

Every line has what we expect and what came out. The exit code is 1 when one of them differs.
"""

import http.server
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import own_user

HERE = Path(__file__).resolve().parent
TEMP = Path(os.environ["RUNNER_TEMP"])
WORKSPACE = Path(os.environ["GITHUB_WORKSPACE"])
VARIABLES = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/tmp", "LANG": "C.UTF-8"}
STRANGE = ["-x", "$HOME", "$(id)", "%n %h", "a\nb", "'\"\\", " ; id", "Gehäuse", "${PATH}", ""]
PYTHON = ("/usr/bin/python3", "-I")
root, work = (Path(tempfile.mkdtemp(dir=TEMP)) for _ in range(2))
units = wrong = 0


def line(what, expected, found, good, runner=None):
    global wrong
    wrong += not good
    print(f"{'ok   ' if good else 'WRONG'} | {what} | expected: {expected} | found: {found}"
          + ("" if runner is None else f" | the runner's user: {runner}"), flush=True)


def start(*tool, memory_kb=2_000_000, seconds=60):
    """Start a tool as its own user. Return the process, the name of its unit and its folder."""
    global units
    units += 1
    unit, folder = f"datum-probe-{os.getpid()}-{units}", work / str(units)
    folder.mkdir()
    folder.chmod(0o777)
    process = subprocess.Popen(own_user.command(unit, root, folder, [HERE], memory_kb, seconds),
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    process.stdin.write(own_user.data([part.replace("FOLDER", str(folder)) for part in tool], VARIABLES))
    process.stdin.close()
    process.stdin = None
    return process, unit, folder


def run(*tool, **limits):
    """Run it to the end. Return the exit code, the output, the seconds it took and its folder."""
    begin = time.monotonic()
    process, unit, folder = start(*tool, **limits)
    try:
        out, said = process.communicate(timeout=100)
    except subprocess.TimeoutExpired:
        print("      it did not end", flush=True)
        subprocess.run(own_user.stop(unit))
        try:
            out, said = process.communicate(timeout=20)
        except subprocess.TimeoutExpired:  # something still holds the output
            out, said = b"", b"it did not stop either"
    if said:
        print("      it said: " + said.decode("utf-8", "replace").strip().replace("\n", "\n      ")[:2000], flush=True)
    return process.returncode, out.decode("utf-8", "replace"), time.monotonic() - begin, folder


def alive(pids):
    return [pid for pid in pids if Path(f"/proc/{pid}/stat").exists()]


def compare_users():
    """The same checks as the other user and as the runner's, to see that a check can also find a yes."""
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), http.server.BaseHTTPRequestHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    other = subprocess.Popen(["sleep", "300"], env={"PROBE": "1"})
    # What a checkout leaves for later steps. Only whether it can be read is printed.
    kept = [*TEMP.glob("git-credentials-*"), WORKSPACE / ".git/config"][0]
    about = {"workspace": str(WORKSPACE), "home": str(Path.home()), "temp": str(TEMP), "token": str(kept), "other": other.pid,
             "port": server.server_port, "address": socket.gethostbyname("github.com")}
    check = str(HERE / "probe_inside.py")
    code, out, _, folder = run(*PYTHON, check, json.dumps({**about, "folder": "FOLDER"}), *STRANGE)
    ours = work / "runner"
    ours.mkdir()
    runner = json.loads(subprocess.run([*PYTHON, check, json.dumps({**about, "folder": str(ours)}), *STRANGE],
                                       stdout=subprocess.PIPE, check=True, env=VARIABLES).stdout)
    other.kill()
    line("run the list of checks", "code 0", f"code {code}", code == 0)
    if code:
        return
    unit = json.loads(out)
    line("user id", "neither 0 nor the runner's", unit["user"], unit["user"] not in (0, os.getuid()), runner["user"])
    line("other groups", "none", unit["groups"], not unit["groups"], runner["groups"])
    for key, what in (
        ("sudo", "become root with sudo"), ("workspace", "see files of the repository"), ("home", "see files in the home folder"),
        ("temp", "see files in the runner's temporary folder"), ("token", f"read {kept.name} of the checkout"),
        ("environ", "read the variables of another process"), ("outside", "connect to a public address"), ("names", "look up a public name"),
        ("aws", "connect to 169.254.169.254"), ("azure", "connect to 168.63.129.16"), ("local", "connect to a server on this machine"),
        ("docker", "talk to Docker"), ("dbus", "talk to D-Bus"), ("resolver", "talk to the name service"), ("namespace", "make a user namespace"),
        ("write workspace", "write to the repository"), ("write temp", "write to the runner's temporary folder"),
        ("write usr", "write to /usr/local/bin"), ("write etc", "write to /etc"),
    ):
        line(what, "no", unit[key], unit[key].startswith("no"), runner[key])
    line("processes of other users that it sees", 0, unit["others"], unit["others"] == 0, runner["others"])
    extra = [name for name in unit["variables"] if name not in (*VARIABLES, "LC_CTYPE")]
    line("variables that it was not given", "none", extra, not extra)
    line("strange file names arrive as they are", "yes", unit["names given"] == STRANGE, unit["names given"] == STRANGE)
    line("write to its own folder", "yes", unit["write folder"], unit["write folder"] == "yes")
    line("we find what it wrote", "yes", (folder / "written-by-the-probe").exists(), (folder / "written-by-the-probe").exists())
    line("start Node.js", "yes", unit["node"], unit["node"] == "yes", runner["node"])


def check_limits():
    for wanted in (1, 65, 124):
        code, *_ = run("/bin/bash", "-c", f"exit {wanted}")
        line(f"exit code {wanted}", wanted, code, code == wanted)
    # Shared memory does not count for ulimit, so only the limit of the unit can stop this.
    use = "import mmap; m = mmap.mmap(-1, 1 << 30); [m.write(bytes(1 << 20)) for _ in range(1024)]; print('used it')"
    code, out, *_ = run(*PYTHON, "-c", use, memory_kb=300_000)
    line("use 1 GB with a limit of 300 MB", "code 137", f"code {code} {out.strip()}", code == 137 and not out)
    code, out, *_ = run(*PYTHON, "-c", "b = bytearray(1 << 30); print('used it')", memory_kb=300_000)
    line("ask for 1 GB at once", "code 1 with a MemoryError", f"code {code} {out.strip()}", code == 1 and not out)
    # Files with a hole in them, which take no room on the disk.
    for size, wanted in ((1_900_000_000, True), (2_100_000_000, False)):
        code, *_ = run("/usr/bin/truncate", "-s", str(size), "FOLDER/large")
        line(f"make a file of {size / 1e9} GB", "yes" if wanted else "no", f"code {code}", (code == 0) == wanted)


def check_ends():
    code, out, seconds, _ = run("/bin/bash", "-c", "setsid sleep 250 & echo $!; setsid bash -c 'trap \"\" TERM; sleep 251; sleep 252' & echo $!; sleep 0.3")
    left = alive(out.split())
    line("processes that it leaves behind", "2 started, none left, code 0, below 2 s", f"{len(out.split())} started, {len(left)} left, code {code}, {seconds:.1f} s",
         len(out.split()) == 2 and not left and code == 0 and seconds < 2)
    code, _, seconds, _ = run("/bin/bash", "-c", "trap '' TERM; while :; do sleep 1; done", seconds=2)
    line("a tool that does not end, with a limit of 2 s", "ends within 8 s, not with code 0", f"{seconds:.1f} s, code {code}", seconds < 8 and code != 0)
    process, unit, _ = start("/bin/bash", "-c", "trap '' TERM; setsid sleep 253 & echo $!; sleep 60")
    pid = process.stdout.readline().decode().strip()
    begin = time.monotonic()
    code = subprocess.run(own_user.stop(unit)).returncode
    try:
        process.communicate(timeout=20)
    except subprocess.TimeoutExpired:
        pass
    seconds = time.monotonic() - begin
    line("stop it from outside", "within 3 s, nothing left", f"{seconds:.1f} s, code {code}, {len(alive([pid]))} left",
         pid != "" and code == 0 and seconds < 3 and not alive([pid]))


def main():
    root.chmod(0o755)
    print(subprocess.run(["systemd-run", "--version"], capture_output=True, text=True).stdout.splitlines()[0])
    code, out, *_ = run("/bin/echo", "it starts")
    line("start", "code 0", f"code {code} {out.strip()}", (code, out) == (0, "it starts\n"))
    if (code, out) != (0, "it starts\n"):
        return
    compare_users()
    check_limits()
    check_ends()
    begin = time.monotonic()
    for _ in range(10):
        run("/bin/true")
    print(f"      10 starts took {time.monotonic() - begin:.2f} s")
    known = subprocess.run(["systemctl", "list-units", "--all", "--plain", "--no-legend", "datum-probe-*"], capture_output=True, text=True).stdout.splitlines()
    line("units left on the machine", 0, len(known), not known)


main()
subprocess.run(["sudo", "-n", "rm", "-rf", "--", work, root])
print(f"\n{wrong} WRONG" if wrong else "\nEverything as expected.")
sys.exit(wrong > 0)
