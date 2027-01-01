# Instrument enclosure

A small original assembly for comparing mechanical revisions. The geometry is
generated in this repository and distributed under its MIT license. It is a
demonstration, not a validated enclosure design.

Revision 2 widens the front connector opening from 14 mm to 30 mm, moves the
mounting carrier 14 mm along its rails and adds a cable guide. The outer
housing dimensions and three front ventilation slots remain unchanged.

These are the dimensions used in the generator. Browser comparisons estimate
surface differences from mesh samples; they do not measure the connector
opening width exactly. The `compair`
command and the GitHub Action check the STEP files exactly.

Regenerate the revision from this directory using Python 3.12 and CadQuery 2.7.0:

```sh
python generate.py enclosure.step
```

The generator fixes the STEP export timestamp. The model uses millimetres.
