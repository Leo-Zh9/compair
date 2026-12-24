"""Run a program as a user of its own. It sees the programs, its folders and what the kernel shows of itself in /proc
and /sys, and no other file of the machine.

systemd starts it, so this needs Linux with systemd, and sudo without a password. The command line of systemd-run
holds only words from here, folders of the runner and numbers. The command of the program, with names from the
repository, goes in as data.
"""

import os
import shutil
import subprocess
from pathlib import Path

LAUNCHER = Path(__file__).with_name("start_tool.sh")
SYSTEMD = Path("/run/systemd/system")  # is there when systemd runs the machine
# The programs and libraries of the machine. A minus sign means that one can be missing.
SYSTEM = ("/usr", "-/bin", "-/lib", "-/lib64", "-/etc/ld.so.cache", "-/etc/alternatives")
SETTINGS = (
    "DynamicUser=yes", "PrivateNetwork=yes", "PrivateTmp=yes", "PrivateDevices=yes", "PrivateIPC=yes", "MountAPIVFS=yes",
    # PrivateDevices leaves the shared memory of the machine in /dev/shm, where every user can write.
    "TemporaryFileSystem=/dev/shm:mode=1777",
    "ProtectSystem=strict", "ProtectProc=invisible", "ProtectKernelTunables=yes", "ProtectKernelModules=yes",
    "ProtectKernelLogs=yes", "ProtectControlGroups=yes", "ProtectClock=yes", "ProtectHostname=yes",
    "NoNewPrivileges=yes", "CapabilityBoundingSet=", "RestrictNamespaces=yes", "RestrictSUIDSGID=yes", "RestrictRealtime=yes",
    "RestrictAddressFamilies=AF_UNIX", "LockPersonality=yes", "SystemCallArchitectures=native", "SystemCallFilter=@system-service",
    "SystemCallErrorNumber=EPERM", "KeyringMode=private", "UMask=0022", "TasksMax=1024", "MemorySwapMax=0",
    # When the memory is used up, the program ends and the launcher can say so.
    "OOMPolicy=continue", "TimeoutStopSec=2",
    # What the program leaves behind ends at once, and the exit code stays that of the program.
    "KillSignal=SIGKILL",
)
# The variables that the programs know. Others can hold a secret of the job.
VARIABLES = ("PATH", "LD_LIBRARY_PATH", "FAIL_ON", *(f"DATUM_{name}" for name in (
    "GEOM", "CACHE", "UNIT", "BASE_UNIT", "HEAD_UNIT", "THRESHOLD", "EQUIVALENCE_BUDGET_S", "MAX_STEP_BYTES", "MAX_DEFINITIONS",
    "MAX_INSTANCES", "PARSE_TIMEOUT_S", "PARSE_MEMORY_BYTES")))


def quoted(path):
    """A path in a list of paths, where a space or a colon would end it."""
    path = str(path)
    minus = "-" * path.startswith("-")
    return minus + '"' + path.removeprefix("-").replace("\\", "\\\\").replace('"', '\\"') + '"'


def command(unit, user, root, folders, readable, memory_kb, seconds):
    """The command that starts the program. root is an empty folder that becomes its /, it works in the first of folders
    and can write to all of them, and it can read readable. All paths are the same as outside."""
    settings = [*SETTINGS, f"User={user}", f"RootDirectory={root}", f"WorkingDirectory={folders[0]}",
                f"MemoryMax={memory_kb}K", f"RuntimeMaxSec={seconds}", *(f"BindPaths={quoted(path)}" for path in folders),
                *(f"BindReadOnlyPaths={quoted(path)}" for path in (*SYSTEM, LAUNCHER, *readable))]
    return ["sudo", "-n", "systemd-run", "--quiet", "--pipe", "--wait", "--collect", "--service-type=exec", f"--unit={unit}",
            *(f"--property={setting}" for setting in settings), "--", "/bin/bash", str(LAUNCHER), str(memory_kb)]


def data(program, variables):
    """What the launcher reads: the command of the program, with all variables that it gets."""
    return b"".join(os.fsencode(part) + b"\0" for part in ("/usr/bin/env", "-i", *(f"{name}={value}" for name, value in variables.items()), *program))


def stop(unit):
    """The command that ends the program and everything that it started, at once."""
    return ["sudo", "-n", "systemctl", "kill", "--signal=KILL", unit]


def remove(folder):
    """The command that removes a folder with what programs left in it as other users, or nothing without sudo."""
    return ["sudo", "-n", "rm", "-rf", "--", str(folder)] if shutil.which("sudo") else None


def why_not(root, folder, readable, node):
    """Why it does not work on this machine, or nothing when a small program could start and read what it has to.
    node is the path of Node.js when the review needs it. It has to start there too."""
    if not SYSTEMD.is_dir():
        return "systemd does not run here"
    for program in ("sudo", "systemd-run"):
        if not shutil.which(program):
            return f"{program} is not installed"
    folder.chmod(0o777)
    test = ["/bin/bash", "-c", 'node=$1; shift; for path; do [[ -r "$path" ]] || { echo "$path cannot be read" >&2; exit 3; }; done; '
            '[[ -z "$node" ]] || "$node" --version > /dev/null 2>&1 || { echo "Node.js does not start as that user" >&2; exit 3; }; echo works > answer',
            "-", node or "", *(str(path) for path in readable if not str(path).startswith("-"))]
    start = command(f"datum-{os.getpid()}-try", f"datum-{os.getpid()}-try", root, [folder], readable, 500_000, 20)
    try:
        run = subprocess.run(start, input=data(test, {}), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=60)
    except subprocess.TimeoutExpired:
        return "it did not start in time"
    if run.returncode or not (folder / "answer").is_file():
        said = run.stderr.decode("utf-8", "replace").split("\n")[0].strip()[:300]
        return said or f"it ended with code {run.returncode}"
    return ""
