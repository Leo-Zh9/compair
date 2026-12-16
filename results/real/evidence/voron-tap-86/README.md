# Voron-Tap #86: the diagonal M3x20 heads overlap Tap_Front

Evidence for a comment on https://github.com/VoronDesign/Voron-Tap/issues/86. Not posted.

## Files

- STEP: `CAD/VORON_Tap_R8.step` at commit `9f64de1367964f6b57a41b0aaa19372976037209` (unchanged at `main` `29e9000`): https://github.com/VoronDesign/Voron-Tap/blob/9f64de1367964f6b57a41b0aaa19372976037209/CAD/VORON_Tap_R8.step
- STL: `STLs/Tap_Front_r8.stl` at the same commit
- Licence: GPL-3.0

## Images

- `section-step.png`: Tap_Front from the STEP, cut through the axis of the +x diagonal M3x20 SHCS, with the screw where the assembly seats it. Grey is Tap_Front, blue the screw, red where they overlap.
- `section-stl.png`: the same cut through the published STL, aligned to the STEP part (they agree within 0.15 mm everywhere).

What they show: the counterbore wall on one side is the sloped roof that lets it print without supports, and the slope starts at the floor. 1 mm out from the floor that wall is 2.09 mm from the screw axis, where the head needs 2.75 mm (Ø5.5). The other side of the bore is 3.00 mm from the axis. The thin red band along the floor is the head modelled 0.165 mm into the floor; the wedge is the real problem.

## Reproduce without datum (FreeCAD, free)

1. Download `VORON_Tap_R8.step` from the link above.
2. In FreeCAD 1.x: File → Import, choose the file. In the tree, under X_Carriage → X Carriage Front, find `Tap_Front` (the largest of the three bodies with that name, about 13,979 mm³) and `M3x20 SHCS v3 (1)` (two of them, the diagonal screws).
3. Select that `Tap_Front` body, then Ctrl-click one `M3x20 SHCS v3 (1)`. Part workbench → Part → Boolean → Intersection.
4. Select the new `Common` and open View → Panels → Python console. Type `App.ActiveDocument.ActiveObject.Shape.Volume`. It prints about 7.49 (mm³). The other screw gives the same.
5. To see the cut: the +x screw's axis runs through (18.705, 20.863, 62.004) mm along (0, 0.766, 0.643), which lies in the plane x = 18.705. Select `Tap_Front` and the screw, Part → Cross-sections → Plane YZ, Position 18.705. In the section, the counterbore wall on its sloped side starts 1.70 mm from the axis at the floor; the head's edge is 2.75 mm from it.
6. Same check on the printed part: open `Tap_Front_r8.stl` in any mesh tool and section the diagonal counterbore through its centre. The pocket has the same sloped side.

I ran steps 2–4 with FreeCAD 26.3 from a script (same import, same boolean): 7.4937 and 7.4939 mm³ for the two screws, and the screw centre in step 5 comes from that run. The 1.70 / 2.09 / 3.00 mm distances come from my section script (below) on both the STEP and the STL, and match a second, separate measurement script (`results/real/voron-tap-front-checks.txt`); I did not measure them in FreeCAD's GUI.

## Reproduce with datum

```bash
datum analyze VORON_Tap_R8.step
```

lists `Tap_Front` × `M3x20 SHCS v3 (1):1` and `:2` as interference, 7.494 mm³ each. The images and the measurements in `measurements.json` come from:

```bash
workers/geometry/.venv/bin/python scripts/render_section.py VORON_Tap_R8.step Tap_Front_r8.stl \
  "X Carriage Front:1 / Tap_Front:1" "X Carriage Front:1 / M3x20 SHCS v3 (1):1" results/real/evidence/voron-tap-86 CAD/VORON_Tap_R8.step
```

## History

7.493 mm³ in r1, 7.494 in r6 and R8. Stepping the screw out along its axis (`scripts/screw_backout.py`): still 0.044 mm³ of overlap at 2.0 mm out, clear at 2.5 mm, at which point its engagement with the heat-set insert in Tap_Upper is down from 1.414 to 0.058 mm³.

## Comment (drag the two PNGs into the comment box where marked)

> I think I can see why in the CAD. In CAD/VORON_Tap_R8.step the two diagonal M3x20 SHCS heads overlap Tap_Front by 7.5 mm³ each where the assembly seats them, and it has been the same since r1.
>
> Here is a cut through the +x screw's axis (grey Tap_Front, blue the screw, red the overlap):
>
> [section-step.png]
>
> The counterbore is fine on one side (3.0 mm from the axis), but on the other side its wall is the sloped printable roof, and the slope starts right at the floor: 1.7 mm from the axis at the floor and 2.1 mm a millimetre out, where the head needs 2.75 mm. The published Tap_Front_r8.stl has the same pocket:
>
> [section-stl.png]
>
> The screw has to stand about 2.5 mm proud before the head clears, and by then it barely reaches the insert in Tap_Upper, which matches what you're seeing. Starting the slope above the head (about 3 mm out from the floor) should let it seat.
>
> To check it without any extra tools: import the STEP in FreeCAD, select the large Tap_Front body and one M3x20 SHCS v3 (1), Part → Boolean → Intersection, and the result's volume is about 7.49 mm³. The screw axis lies in the plane x = 18.705, so Part → Cross-sections → Plane YZ at 18.705 shows the cut above.
