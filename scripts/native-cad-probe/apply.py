"""Apply the opt-in source-bounds probe to exactly occt-import-js 0.0.23.

Use a disposable upstream source checkout, not site/node_modules or the
production WASM. The source hashes are Git blob hashes of the pinned tag,
after normalizing CRLF to LF (the npm archive uses CRLF).
"""
import argparse
import hashlib
import subprocess
from pathlib import Path

UPSTREAM = "c2148e54b456b571238d35cac037d304053d64b2"
OCCT = "d2abb6d844231cb8f29be6894440874a4700e4a5"
HASHES = {
    "importer.hpp": "2ef861637c04254b2153b5ab0ac374ca45a4f4d4",
    "importer-brep.cpp": "b7c415876e79915b606cc4d7dacc639d4f7c7081",
    "importer-xcaf.cpp": "820f3a72793f97caf113ed798ee26553567c7b2e",
    "js-interface.cpp": "bb382e8a0e8ded338b8382b25d58e5b328ade3ca",
}

def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Unexpected source anchor: {old!r}")
    return text.replace(old, new, 1)

def transform(root):
    source = root / "occt-import-js/src"
    header = source / "native-bounds.hpp"
    if header.exists():
        raise ValueError("Probe already applied or native-bounds.hpp exists")
    files = {}
    for name, expected in HASHES.items():
        content = (source / name).read_bytes().replace(b"\r\n", b"\n")
        sha = hashlib.sha1(f"blob {len(content)}\0".encode() + content, usedforsecurity=False).hexdigest()
        if sha != expected:
            raise ValueError(f"Wrong upstream source for {name}: {sha}")
        files[name] = content.decode("utf-8")

    h = files["importer.hpp"]
    h = replace_once(h, "class Importer;", "class Importer;\nclass TopoDS_Shape;")
    h = replace_once(h, "virtual ~Mesh ();", "virtual ~Mesh ();\n    virtual const TopoDS_Shape* NativeShape () const { return nullptr; }")
    files["importer.hpp"] = h
    for name, cls in (("importer-brep.cpp", "BrepShapeMesh"), ("importer-xcaf.cpp", "XcafShapeMesh")):
        # Only the concrete whole shape, not the standalone face grouping.
        text = files[name]
        start = text.index(f"class {cls} : public Mesh")
        stop = text.index("\nprivate:", start)
        body = text[start:stop]
        anchor = "    virtual std::string GetName () const override\n"
        body = replace_once(body, anchor, "    virtual const TopoDS_Shape* NativeShape () const override { return &shape; }\n\n" + anchor)
        files[name] = text[:start] + body + text[stop:]

    j = files["js-interface.cpp"]
    j = replace_once(j, "#include <emscripten/bind.h>", "#include <emscripten/bind.h>\n#include \"native-bounds.hpp\"")
    j = replace_once(j, "HierarchyWriter (emscripten::val& meshesArr) :", "HierarchyWriter (emscripten::val& meshesArr, bool sourceBounds) :")
    j = replace_once(j, "mMeshCount (0)", "mMeshCount (0), mSourceBounds (sourceBounds), mNativeBudget (100000)")
    j = replace_once(j, 'meshObj.set ("brep_faces", brepFaceArr);', 'meshObj.set ("brep_faces", brepFaceArr);\n            if (mSourceBounds) {\n                meshObj.set ("native_bounds", SourceBounds (mesh.NativeShape (), mNativeBudget));\n            }')
    j = replace_once(j, "int mMeshCount;", "int mMeshCount;\n    bool mSourceBounds;\n    int mNativeBudget;")
    j = replace_once(j, "const ImportParams& params)\n{\n    emscripten::val resultObj", "const ImportParams& params, bool sourceBounds)\n{\n    emscripten::val resultObj")
    j = replace_once(j, "HierarchyWriter hierarchyWriter (meshesArr);", "HierarchyWriter hierarchyWriter (meshesArr, sourceBounds);")
    # Strict opt-in; all non-probe callers get unchanged output and no work.
    marker = "static ImportParams GetImportParams (const emscripten::val& paramsVal)"
    j = replace_once(j, marker, """static bool WantsSourceBounds (const emscripten::val& params)
{
    return !params.isUndefined () && !params.isNull () &&
        params.hasOwnProperty ("sourceBounds") &&
        params["sourceBounds"].strictlyEquals (emscripten::val (true));
}

""" + marker)
    old = "return ImportFile (importer, buffer, importParams);"
    if j.count(old) != 3:
        raise ValueError("Expected three importer entry points")
    j = j.replace(old, "return ImportFile (importer, buffer, importParams, WantsSourceBounds (params));")
    files["js-interface.cpp"] = j
    # Validate every anchor before touching the source tree.
    for name, content in files.items():
        (source / name).write_text(content, encoding="utf-8", newline="\n")
    header.write_bytes(Path(__file__).with_name("native-bounds.hpp").read_bytes())

def verify_checkout(root):
    def head(directory):
        return subprocess.check_output(["git", "-C", str(directory), "rev-parse", "HEAD"], text=True).strip()
    if head(root) != UPSTREAM or head(root / "occt") != OCCT:
        raise ValueError("Checkout must be the pinned importer commit and pinned OCCT submodule")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    parser.add_argument("--source-only", action="store_true", help="validate and modify an isolated copy of npm source files; not a build-ready checkout")
    args = parser.parse_args()
    if not args.source_only:
        verify_checkout(args.upstream)
    transform(args.upstream)
    print(f"Applied experimental source measurement probe to {args.upstream}")
