"""Downloads the pairs in manifest.json into .data/datasets/<name>/{base,head}.step and
records each file's sha256 in .data/datasets/fetched.json."""

import hashlib
import json
import os
import sys
import urllib.parse
import urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(ROOT, ".data", "datasets")
MAX = 60 * 1024 * 1024


def fetch(repo, commit, path, dst):
    url = f"https://raw.githubusercontent.com/{repo}/{commit}/{urllib.parse.quote(path)}"
    if os.path.exists(dst):
        return
    with urllib.request.urlopen(url, timeout=120) as r, open(dst + ".part", "wb") as f:
        n = 0
        while chunk := r.read(1 << 20):
            n += len(chunk)
            if n > MAX:
                raise RuntimeError(f"{url} is larger than {MAX} bytes")
            f.write(chunk)
    os.replace(dst + ".part", dst)


def main():
    with open(os.path.join(os.path.dirname(__file__), "manifest.json")) as f:
        m = json.load(f)
    only = set(sys.argv[1:])
    got = {}
    for p in m["pairs"]:
        if only and p["name"] not in only:
            continue
        d = os.path.join(OUT, p["name"])
        os.makedirs(d, exist_ok=True)
        for side in ("base", "head"):
            dst = os.path.join(d, f"{side}.step")
            fetch(p["repo"], p[side]["commit"], p[side]["path"], dst)
            with open(dst, "rb") as f:
                head = f.read(64)
            if not head.lstrip(b"\xef\xbb\xbf").lstrip().startswith(b"ISO-10303-21;"):
                raise RuntimeError(f"{dst} is not a STEP file (git LFS pointer?)")
            got[f"{p['name']}/{side}"] = hashlib.sha256(open(dst, "rb").read()).hexdigest()
            print(p["name"], side, os.path.getsize(dst), flush=True)
    with open(os.path.join(OUT, "fetched.json"), "w") as f:
        json.dump(got, f, indent=1, sort_keys=True)


main()
