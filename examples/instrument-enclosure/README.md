# Instrument enclosure

A small original assembly for comparing mechanical revisions. The geometry is
generated in this repository and distributed under its MIT license. It is a
demonstration, not a validated enclosure design.

Revision 1 uses a 120 × 84 × 24 mm housing with a 14 mm front connector opening,
an internal mounting carrier and three ventilation slots.

Regenerate the revision from this directory using Python 3.12 and CadQuery 2.7.0:

```sh
python generate.py enclosure.step
```

The generator fixes the STEP export timestamp. The model uses millimetres.
