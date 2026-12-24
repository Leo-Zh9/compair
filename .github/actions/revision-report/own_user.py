"""Run a tool as a user of its own. It sees the programs and one folder to work in, and nothing else of the machine.

systemd starts it, so this needs Linux with systemd and sudo. The command line of systemd-run holds only words from
here and folders of the runner. The command of the tool, with names from the repository, goes in as data.
"""

import os
from pathlib import Path

LAUNCHER = Path(__file__).with_name("start_tool.sh")
# The programs and libraries of the machine. A minus sign means that one can be missing.
SYSTEM = ("/usr", "-/bin", "-/lib", "-/lib64", "-/etc/ld.so.cache", "-/etc/alternatives")
SETTINGS = (
    "DynamicUser=yes", "PrivateNetwork=yes", "PrivateTmp=yes", "PrivateDevices=yes", "PrivateIPC=yes", "MountAPIVFS=yes",
    "ProtectSystem=strict", "ProtectProc=invisible", "ProtectKernelTunables=yes", "ProtectKernelModules=yes",
    "ProtectKernelLogs=yes", "ProtectControlGroups=yes", "ProtectClock=yes", "ProtectHostname=yes",
    "NoNewPrivileges=yes", "CapabilityBoundingSet=", "RestrictNamespaces=yes", "RestrictSUIDSGID=yes", "RestrictRealtime=yes",
    "RestrictAddressFamilies=AF_UNIX", "LockPersonality=yes", "SystemCallArchitectures=native", "SystemCallFilter=@system-service",
    "SystemCallErrorNumber=EPERM", "KeyringMode=private", "UMask=0022", "TasksMax=1024", "MemorySwapMax=0",
    # When the memory is used up, the tool ends and the launcher can say so.
    "OOMPolicy=continue", "TimeoutStopSec=2",
    # What the tool leaves behind ends at once, and the exit code stays that of the tool.
    "KillSignal=SIGKILL",
)


def command(unit, root, folder, programs, memory_kb, seconds):
    """The command that starts the tool. root is an empty folder, folder the one to work in, which everybody may write to."""
    settings = [*SETTINGS, f"RootDirectory={root}", f"BindPaths={folder}", f"WorkingDirectory={folder}", f"MemoryMax={memory_kb}K",
                f"RuntimeMaxSec={seconds}", *(f"BindReadOnlyPaths={path}" for path in (*SYSTEM, LAUNCHER, *programs))]
    return ["sudo", "-n", "systemd-run", "--quiet", "--pipe", "--wait", "--collect", "--service-type=exec", f"--unit={unit}",
            *(f"--property={setting}" for setting in settings), "--", "/bin/bash", str(LAUNCHER), str(memory_kb)]


def data(tool, variables):
    """What the launcher reads: the command of the tool, with all variables that it gets."""
    return b"".join(os.fsencode(part) + b"\0" for part in ("/usr/bin/env", "-i", *(f"{name}={value}" for name, value in variables.items()), *tool))


def stop(unit):
    """The command that ends the tool and everything that it started, at once."""
    return ["sudo", "-n", "systemctl", "kill", "--signal=KILL", unit]
