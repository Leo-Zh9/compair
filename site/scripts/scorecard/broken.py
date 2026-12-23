"""Makes files that are damaged, hostile or too large, each beside a sound one:
  python scripts/scorecard/broken.py OUT
The page has to refuse them with a reason, or list a change. OUT/pairs.json has what is wrong with each."""
import io
import json
import random
import re
import struct
import sys
import zipfile
from pathlib import Path

import numpy as np

import made
from made_files import CAD, MESH, write, write_dxf, write_urdf

PART = [["plate_1", "plate", dict(x=60, y=40, z=5, d=6, hx=12, hy=10), [0, 0, 0, 0]],
        ["spacer_2", "spacer", dict(d=20, i=9, h=30), [80, 0, 0, 0]]]
HARMLESS = {"h-step-loop"}  # the shape is still the same
KINDS = [*CAD, *MESH, "dxf", "urdf"]
BOMB = '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaaaaaaaaaaaa">' + "".join(
    f'<!ENTITY {b} "{f"&{a};" * 20}">' for a, b in zip("abcdefgh", "bcdefghi")) + "]>"
OUTSIDE = '<!DOCTYPE x [<!ENTITY a SYSTEM "https://example.com/secret">]>'
PAGE = b"<!DOCTYPE html><html><head><title>Page not found</title></head><body>404: Not Found</body></html>"
POINTER = b"version https://git-lfs.github.com/spec/v1\noid sha256:" + b"4d7a" * 16 + b"\nsize 12345\n"
TAG = "<img src=x onerror=fetch('https://example.com')>"
MARKUP = TAG.replace("<", "&lt;").replace(">", "&gt;")


def sound(path):
    rng = random.Random("sound")
    if path.suffix == ".dxf":
        write_dxf(path, made.drawing(rng))
    elif path.suffix == ".urdf":
        write_urdf(path, made.robot(rng))
    else:
        write(path, made.built(PART))
    return path.read_bytes()


def damaged(kind, data):
    """What can happen to every file on its way."""
    for share in (10, 50, 90):
        yield f"cut-{share}", f"Only the first {share} % of the file.", data[:len(data) * share // 100]
    yield "zeros", "The right length, but only zeros.", bytes(len(data))
    yield "noise", "Random bytes.", random.Random(kind).randbytes(20000)
    yield "hole", "One block of 4 KB in the middle is zeros.", data[:len(data) // 2] + bytes(4096) + data[len(data) // 2 + 4096:]
    yield "page", "An error page of a website instead of the file.", PAGE
    yield "pointer", "A Git LFS pointer instead of the file.", POINTER
    yield "empty", "An empty file.", b""


def glb(data, change):
    """The same GLB with another JSON part."""
    size, = struct.unpack("<I", data[12:16])
    text = json.loads(data[20:20 + size])
    change(text)
    text = json.dumps(text).encode()
    text += b" " * (-len(text) % 4)
    rest = data[20 + size:]
    return data[:8] + struct.pack("<I", 20 + len(text) + len(rest)) + struct.pack("<I", len(text)) + b"JSON" + text + rest


def package(data, name="3D/3dmodel.model", change=lambda text: text):
    """The same 3MF with another model."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as old, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as new:
        for item in old.namelist():
            model = item == "3D/3dmodel.model"
            new.writestr(name if model else item, change(old.read(item).decode()) if model else old.read(item))
    return out.getvalue()


def named(text, name, more=""):
    """The first part of an XML file with another name, and with more after the declaration."""
    return after_declaration(re.sub(r'name="(plate_1|arm)"', f'name="{name}"', text, count=1), more)


def after_declaration(text, more):
    end = text.index("?>") + 2
    return text[:end] + more + text[end:]


def hostile(files):
    """Files that are written to break a reader, or that lie about what is in them."""
    data = files["stl"]
    corners = lambda value: data[:96] + struct.pack("<9f", *[value] * 9) + data[132:]
    yield "stl", "count", "Says that it has 4,294,967,295 triangles.", data[:80] + struct.pack("<I", 2 ** 32 - 1) + data[84:]
    yield ("stl", "more", "Says that it has 1,000 triangles more than there are.",
           data[:80] + struct.pack("<I", struct.unpack("<I", data[80:84])[0] + 1000) + data[84:])
    yield "stl", "nan", "One triangle without numbers (NaN).", corners(float("nan"))
    yield "stl", "infinite", "One triangle at infinity.", corners(float("inf"))
    yield "stl", "far", "One corner at 1e38 mm.", corners(1e38)
    yield "stl", "flat", "Every triangle is one point.", data[:84] + bytes(len(data) - 84)
    text = files["obj"].decode()
    yield "obj", "index", "A triangle with a corner that is not there.", (text + "f 1 2 999999999\n").encode()
    yield "obj", "zero", "A triangle with corner 0, and OBJ counts from 1.", (text + "f 0 1 2\n").encode()
    yield "obj", "back", "A triangle that counts back to before the first corner.", (text + "f -1 -2 -999999\n").encode()
    yield "obj", "word", "A corner with words instead of numbers.", text.replace("\nv ", "\nv one two three\nv ", 1).encode()
    data = files["glb"]
    yield ("glb", "count", "Says that a list has 4,000,000,000 entries.",
           glb(data, lambda j: j["accessors"][0].update(count=4 * 10 ** 9)))
    yield ("glb", "beyond", "A list that starts behind the end of the file.",
           glb(data, lambda j: j["bufferViews"][0].update(byteOffset=10 ** 9)))
    yield ("glb", "cycle", "Two nodes that contain each other.",
           glb(data, lambda j: (j["nodes"][0].update(children=[1]), j["nodes"][1].update(children=[0]))))
    elsewhere = dict(uri="https://example.com/a.bin", byteLength=9)
    outside = lambda j: (j["buffers"].append(elsewhere), j["bufferViews"][0].update(buffer=1))
    yield "glb", "outside", "Its data is at another address.", glb(data, outside)
    yield ("glb", "markup", "A part with a name that is HTML.",
           glb(data, lambda j: [part[0].update(name=TAG) for part in (j["nodes"], j["meshes"])]))
    data = files["3mf"]
    yield "3mf", "none", "The package has no model.", package(data, name="3D/other.txt")
    yield "3mf", "bomb", "Unpacks to 500 MB.", package(data, change=lambda t: t.replace("<build>", " " * 5 * 10 ** 8 + "<build>"))
    yield "3mf", "entities", "A few words that grow to gigabytes.", package(data, change=lambda t: named(t, "&i;", BOMB))
    yield "3mf", "outside", "Asks for a file at another address.", package(data, change=lambda t: named(t, "&a;", OUTSIDE))
    holds = lambda a, b: f'<object id="{a}" type="model"><components><component objectid="{b}"/></components></object>'
    inside = holds(8, 9) + holds(9, 8) + "</resources>"
    yield ("3mf", "cycle", "Two objects that contain each other.",
           package(data, change=lambda t: t.replace("</resources>", inside).replace('<item objectid="1"', '<item objectid="8"')))
    yield ("3mf", "index", "A triangle with a corner that is not there.",
           package(data, change=lambda t: t.replace('v1="0"', 'v1="99999999"', 1)))
    yield ("3mf", "nan", "A place without numbers (NaN).",
           package(data, change=lambda t: t.replace('transform="1.000000', 'transform="NaN', 1)))
    yield "3mf", "markup", "A part with a name that is HTML.", package(data, change=lambda t: named(t, MARKUP))
    text = files["dae"].decode()
    yield "dae", "entities", "A few words that grow to gigabytes.", named(text, "&i;", BOMB).encode()
    yield "dae", "outside", "Asks for a file at another address.", named(text, "&a;", OUTSIDE).encode()
    yield ("dae", "link", "A part that is at another address.",
           text.replace('url="#g0"', 'url="https://example.com/a.dae#g0"').encode())
    yield "dae", "index", "A triangle with a corner that is not there.", text.replace("<p>", "<p>99999999 ", 1).encode()
    yield ("dae", "cycle", "A node that contains itself.",
           text.replace("<matrix>", '<instance_node url="#n"/><matrix>', 1).replace("<node ", '<node id="n" ', 1).encode())
    text = files["urdf"].decode()
    yield "urdf", "entities", "A few words that grow to gigabytes.", named(text, "&i;", BOMB).encode()
    yield "urdf", "outside", "Asks for a file at another address.", named(text, "&a;", OUTSIDE).encode()
    yield ("urdf", "cycle", "A link that is its own parent.",
           text.replace('parent link="link0"', 'parent link="link1"').encode())
    yield ("urdf", "deep", "100,000 elements inside each other.",
           text.replace("</robot>", "<a>" * 10 ** 5 + "</a>" * 10 ** 5 + "</robot>").encode())
    yield ("urdf", "link", "A mesh at another address.",
           text.replace('<box size="', '<mesh filename="https://example.com/a.stl"/><box size="', 1).encode())
    yield "urdf", "markup", "A link with a name that is HTML.", text.replace('"link1"', f'"{MARKUP}"').encode()
    text = files["dxf"].decode()
    insert = lambda handle: f"0\nINSERT\n5\n{handle}\n2\nA\n10\n1\n20\n0\n"
    block = ("0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nA\n10\n0\n20\n0\n" + insert(900) + "0\nENDBLK\n0\nENDSEC\n"
             + "0\nSECTION\n2\nENTITIES\n" + insert(901))
    yield "dxf", "cycle", "A block that contains itself.", text.replace("0\nSECTION\n2\nENTITIES\n", block, 1).encode()
    circle = text.index("CIRCLE")
    sized = lambda radius: (text[:circle] + text[circle:].replace("\n40\n", f"\n40\n{radius}\n999\n", 1)).encode()
    yield "dxf", "radius", "A circle with a radius of 1e300.", sized("1e300")
    yield "dxf", "word", "A circle with words instead of a radius.", sized("wide")
    text = files["step"].decode()
    yield ("step", "header", "Only the header, without a part.",
           (text[:text.index("DATA;")] + "DATA;\nENDSEC;\nEND-ISO-10303-21;\n").encode())
    yield ("step", "loop", "A part that refers to itself. Its shape is the same.",
           text.replace("#10 = ", "#10 = PRODUCT('a','a','',(#10));\n#99999 = ", 1).encode())
    yield ("step", "markup", "A part with a name that is HTML.",
           text.replace("'plate_1'", "'" + TAG.replace("'", "''") + "'").encode())
    yield ("step", "numbers", "Every size is 1e300.",
           text.replace("CARTESIAN_POINT('',(0.,0.,0.))", "CARTESIAN_POINT('',(1.E300,0.,0.))").encode())
    yield "step", "long", "A name of 5 MB.", text.replace("'plate_1'", "'" + "a" * 5 * 10 ** 6 + "'").encode()


def grid(count):
    """A binary STL with so many triangles, side by side."""
    records = np.zeros(count, dtype=[("normal", "<f4", 3), ("corners", "<f4", (3, 3)), ("rest", "<u2")])
    x, y = np.arange(count) % 2000, np.arange(count) // 2000
    records["corners"] = np.stack([np.stack([x + a, y + b, np.zeros(count)], 1) for a, b in ((0, 0), (.9, 0), (0, .9))], 1)
    return bytes(80) + struct.pack("<I", count) + records.tobytes()


def huge(files):
    yield "stl", "at-the-limit", "3,999,999 triangles, 200 MB. It has to open.", grid(3_999_999)
    yield "stl", "above-the-limit", "4,000,001 triangles.", grid(4_000_001)
    yield "step", "above-the-limit", "101 MB.", files["step"] + b" " * (101 << 20)
    yield "obj", "large", "95 MB, 1,000,000 corners and 1,000,000 triangles.", (
        "\n".join(f"v {i % 1000}.123456 {i // 1000}.123456 0.123456789012345678901234567890" for i in range(10 ** 6)) + "\n"
        + "\n".join(f"f {i} {i + 1} {i + 1000}" for i in range(1, 10 ** 6 - 1000)) + "\n").encode()
    names = "".join(f'<item objectid="1" transform="1 0 0 0 1 0 0 0 1 {i % 100 * 70} {i // 100 * 50} 0"/>' for i in range(5001))
    yield ("3mf", "parts", "5,001 parts.",
           package(files["3mf"], change=lambda t: t[:t.index("<build>")] + "<build>" + names + "</build></model>"))
    circle = lambda i: f"0\nCIRCLE\n5\n{i + 4096:X}\n8\n0\n10\n{i % 100 * 10}\n20\n{i // 100 * 10}\n40\n2\n"
    yield ("dxf", "entities", "5,001 circles.",
           ("0\nSECTION\n2\nENTITIES\n" + "".join(map(circle, range(5001))) + "0\nENDSEC\n0\nEOF\n").encode())


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    files, pairs = {}, []
    for kind in KINDS:
        files[kind] = sound(out / f"sound.{kind}")
    cases = [("Damaged files", kind, *case) for kind in KINDS for case in damaged(kind, files[kind])]
    cases += [("Hostile files", *case) for case in hostile(files)] + [("Huge files", *case) for case in huge(files)]
    for group, kind, name, facts, data in cases:
        id = f"{group[0].lower()}-{kind}-{name}"
        (out / f"{id}.{kind}").write_bytes(data)
        more = dict(damaged=True) if group == "Damaged files" else {}
        pairs.append(dict(id=id, group=group, changed=id not in HARMLESS, broken=True, **more, facts=facts,
                          old=f"sound.{kind}", new=f"{id}.{kind}"))
    (out / "pairs.json").write_text(json.dumps(pairs, indent=1, ensure_ascii=False) + "\n")
    print(len(pairs), "pairs")


if __name__ == "__main__":
    main()
