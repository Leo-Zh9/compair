# Gantry review demo

A designed demonstration assembly under the repository's MIT licence. The two STEP files contain a nested gantry assembly with repeated parts.

R2 adds a 26 mm opening to both carriage plates, moves the rear carriage 70 mm, adds a cable guide and removes a support. Datum computes the comparison from these files. The expected operations are in `changes.json`.

Regenerate from the repository root with `freecadcmd examples/gantry-review/generate.py`. A system Python with FreeCAD modules can also run the script, for example `PYTHONPATH=/usr/lib/freecad/lib /usr/bin/python3 examples/gantry-review/generate.py`.
