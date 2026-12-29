"""Keep the comment up to date while files are compared, and say what is missing when a run ends early.

compare.py calls post() during the review. The Action runs this file when a review did not reach its comment.
"""

import os
import signal
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from render_comment import summary_settings
from results import FOLDER, RESULTS, collect, copies_among, policy, read, read_files, write_report, wrong_input

KEPT = FOLDER / "compair-comment"  # which comment this run wrote, see comment.sh
SEND_SECONDS = 60


def send(command, env):
    """Run comment.sh in a group of its own, so that the limit of time also ends gh."""
    process = subprocess.Popen(command, env=env, start_new_session=True)
    try:
        process.wait(SEND_SECONDS)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()


def post(token, running=False, send=send):
    """Give comment.sh the results that are there. While the review runs, a file without one is left out,
    and before the first one only a comment of an earlier run is changed."""
    if not token or read(FOLDER / "compair-setup.json"):  # the example of a new setup has no progress
        return
    files = read_files()
    changed = [i for i, (status, *_) in enumerate(files) if status not in ("A", "D")]
    settings = summary_settings()
    if not (settings["PR"] and changed):  # a run without a pull request has no comment
        return
    done = {i for i in changed if (RESULTS / f"{i}.done").exists()}
    chosen = [(i, file) for i, file in enumerate(files) if not running or i in done or i not in changed]
    fail_on, prints = policy(), not running and bool(os.environ.get("STL_DIR"))
    copies = copies_among(os.environ["BASE"], os.environ["HEAD"], files, fail_on)
    records, _, failed = collect(chosen, fail_on, prints, copies=copies)
    # Not the folder of the final report, which is uploaded and must have every file.
    folder = FOLDER / "compair-progress"
    folder.mkdir(exist_ok=True)
    more = {"filesToCompare": len(changed)} if running else {}
    if running or not (RESULTS / "reported").exists():
        more["noFullReport"] = True
    write_report(folder / "compair-report.json", os.environ["BASE"], os.environ["HEAD"], records, **more)
    env = {**os.environ, **settings, "COMMENT_DETAIL": os.environ.get("COMMENT_DETAIL", "standard"),
           "RUNNER_TEMP": str(folder), "COMPAIR_COMMENT_KEPT": str(KEPT), "GH_TOKEN": token, "REPORT_HEAD": os.environ["HEAD"],
           "CHANGED_FILES": "0" if running and not done else str(len(files)), "REPORT_FAILED": str(failed).lower()}
    env.pop("STL_DIR", None)  # there is no job summary yet to point to for the print check
    send(["bash", Path(__file__).with_name("comment.sh")], env)


if __name__ == "__main__" and not wrong_input():  # report.sh then started no review, and says why
    post(os.environ.get("COMPAIR_COMMENT_TOKEN", ""))
