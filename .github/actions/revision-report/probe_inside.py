"""What this process can and cannot do on the machine, as JSON. It never prints what it could read. See probe.py."""

import ctypes
import json
import os
import socket
import subprocess
import sys
from pathlib import Path

about = json.loads(sys.argv[1])
folder = Path(about["folder"])


def answer(action, *values):
    """Yes when it worked, or else the reason."""
    try:
        result = action(*values)
        return "yes" if result is None else result
    except Exception as error:
        return "no, " + (os.strerror(error.errno) if isinstance(error, OSError) and error.errno else type(error).__name__)


def read(path):
    Path(path).read_bytes()


def look_into(path):
    """Whether there is any file. The folders above the ones that it was given exist, and are empty."""
    given = (str(folder), str(Path(__file__).parent))
    for place, _, files in os.walk(path):
        if files and not place.startswith(given):
            return None
    return "no, not one file"


def write(path):
    path = Path(path) / "written-by-the-probe"
    path.write_text("x")
    if path.parent != folder:
        path.unlink()


def connect(host, port):
    socket.create_connection((host, port), 5).close()


def talk_to(path):
    with socket.socket(socket.AF_UNIX) as end:
        end.connect(path)


def look_up(name):
    socket.getaddrinfo(name, 443)


def start(*command):
    code = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, timeout=20).returncode
    return f"no, exit code {code}" if code else None


def new_namespace():
    if ctypes.CDLL(None, use_errno=True).unshare(0x10000000):  # a user namespace
        raise OSError(ctypes.get_errno(), "")


def others():
    """How many processes of other users it can see."""
    seen = 0
    for path in Path("/proc").glob("[0-9]*"):
        try:
            seen += path.stat().st_uid != os.getuid()
        except OSError:
            pass
    return seen


print(json.dumps({
    "user": os.getuid(),
    "groups": sorted(set(os.getgroups()) - {os.getgid()}),
    "others": others(),
    "variables": sorted(os.environ),
    "names given": sys.argv[2:],
    "sudo": answer(start, "sudo", "-n", "true"),
    "workspace": answer(look_into, about["workspace"]),
    "home": answer(look_into, about["home"]),
    "temp": answer(look_into, about["temp"]),
    "token": answer(read, about["token"]),
    "environ": answer(read, f"/proc/{about['other']}/environ"),
    "outside": answer(connect, about["address"], 443),
    "names": answer(look_up, "github.com"),
    "aws": answer(connect, "169.254.169.254", 80),
    "azure": answer(connect, "168.63.129.16", 80),
    "local": answer(connect, "127.0.0.1", about["port"]),
    "docker": answer(talk_to, "/run/docker.sock"),
    "dbus": answer(talk_to, "/run/dbus/system_bus_socket"),
    "resolver": answer(talk_to, "/run/systemd/resolve/io.systemd.Resolve"),
    "namespace": answer(new_namespace),
    "write folder": answer(write, folder),
    "write workspace": answer(write, about["workspace"]),
    "write temp": answer(write, about["temp"]),
    "write usr": answer(write, "/usr/local/bin"),
    "write etc": answer(write, "/etc"),
    "node": answer(start, "node", "-e", "process.exit(require('os').cpus().length ? 0 : 1)"),
}))
