"""Regression for the exact-release patcher; pass the installed npm package."""
import argparse
import shutil
import tempfile
import unittest
from pathlib import Path
from apply import HASHES, transform

class PatcherTest(unittest.TestCase):
    package: Path

    def copy(self, directory):
        root = Path(directory)
        source = root / "occt-import-js/src"
        source.mkdir(parents=True)
        for name in HASHES:
            shutil.copyfile(self.package / "occt-import-js/src" / name, source / name)
        return root, source

    def test_isolated_patch_and_opt_in(self):
        with tempfile.TemporaryDirectory() as d:
            root, source = self.copy(d)
            transform(root)
            self.assertIn("virtual const TopoDS_Shape* NativeShape ()", (source / "importer.hpp").read_text())
            for name in ("importer-brep.cpp", "importer-xcaf.cpp"):
                self.assertEqual((source / name).read_text().count("return &shape;"), 1)
            interface = (source / "js-interface.cpp").read_text()
            self.assertEqual(interface.count("WantsSourceBounds (params)"), 3)
            self.assertIn('params["sourceBounds"].strictlyEquals (emscripten::val (true))', interface)
            self.assertIn("if (mSourceBounds)", interface)
            self.assertIn("BRepBndLib::AddOptimal (*shape, box, false, false)", (source / "native-bounds.hpp").read_text())
            with self.assertRaises(ValueError):
                transform(root)

    def test_tamper_refused_before_any_edit(self):
        with tempfile.TemporaryDirectory() as d:
            root, source = self.copy(d)
            (source / "js-interface.cpp").write_text("not pinned")
            before = {p.name: p.read_bytes() for p in source.iterdir()}
            with self.assertRaises(ValueError):
                transform(root)
            self.assertEqual(before, {p.name: p.read_bytes() for p in source.iterdir()})

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("package", type=Path)
    args = p.parse_args()
    PatcherTest.package = args.package.resolve()
    unittest.main(argv=[__file__])
