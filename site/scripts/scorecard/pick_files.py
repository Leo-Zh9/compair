"""Draws the 300 public files of files.json, so that anybody can see that nobody chose them:
  python scripts/scorecard/pick_files.py [--check]
Each format takes one file after the other from every repository that has some, in an order that is drawn at random
with a fixed seed. --check only compares the result with files.json."""
import json
import random
import subprocess
import sys
import tempfile
from collections import defaultdict
from pathlib import Path

LIST = Path(__file__).with_name("files.json")
FORMATS = {"step": 70, "iges": 9, "brep": 20, "stl": 50, "obj": 30, "glb": 30, "dae": 20, "3mf": 35, "dxf": 25, "urdf": 11}
SAME = {"stp": "step", "igs": "iges"}


def paths(repo, commit):
    """The names of all files at a commit. The files themselves are not downloaded."""
    with tempfile.TemporaryDirectory() as folder:
        git = lambda *words: subprocess.run(["git", "-C", folder, *words], check=True, capture_output=True, text=True).stdout
        git("init", "--quiet", "--bare")
        git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", f"https://github.com/{repo}", commit)
        return sorted(git("-c", "core.quotepath=off", "ls-tree", "-r", "--name-only", commit).splitlines())


def pick(sources):
    found = defaultdict(lambda: defaultdict(list))
    for source in sorted(sources, key=lambda source: source["repo"]):
        for path in paths(source["repo"], source["commit"]):
            kind = path.rsplit(".", 1)[-1].lower()
            kind = SAME.get(kind, kind)
            if kind in FORMATS and "nonbsd" not in path.lower():  # a folder with another license
                found[kind][source["repo"]].append(path)
    rng, picked = random.Random("public files"), defaultdict(list)
    for kind, count in FORMATS.items():
        left = {repo: rng.sample(names, len(names)) for repo, names in found[kind].items()}
        while count and any(left.values()):
            for repo in left:
                if left[repo] and count:
                    picked[repo].append(left[repo].pop())
                    count -= 1
    return [dict(source, files=picked[source["repo"]]) for source in sources]


if __name__ == "__main__":
    sources = json.loads(LIST.read_text())
    result = pick(sources)
    if "--check" not in sys.argv:
        LIST.write_text(json.dumps(result, indent=1, ensure_ascii=False) + "\n")
    elif result != sources:
        raise SystemExit("files.json has other files than those that are drawn.")
    print(sum(len(source["files"]) for source in result), "files")
