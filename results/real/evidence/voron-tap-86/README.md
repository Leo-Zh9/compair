# Voron-Tap #86: the diagonal M3x20 heads overlap Tap_Front

Evidence for my comment on Voron-Tap#86, posted 16 Dec 2026: https://github.com/VoronDesign/Voron-Tap/issues/86#issuecomment-7757268517 (text in `comment.md`).

## Files

- STEP: `CAD/VORON_Tap_R8.step` at commit `9f64de1367964f6b57a41b0aaa19372976037209` (unchanged at `main` `29e9000`): https://github.com/VoronDesign/Voron-Tap/blob/9f64de1367964f6b57a41b0aaa19372976037209/CAD/VORON_Tap_R8.step
- STL: `STLs/Tap_Front_r8.stl` at the same commit
- Licence: GPL-3.0

## Images

- `section-step.png`: Tap_Front from the STEP, cut through the axis of the +x diagonal M3x20 SHCS, with the screw where the assembly places it. Grey is Tap_Front, blue the screw. Red is where the sloped counterbore wall cuts into the head; amber is a thin band where the assembly places the head 0.16 mm into the counterbore floor.
- `section-stl.png`: the same cut through the published STL, aligned to the STEP part (they agree within 0.15 mm everywhere).

## Numbers (`measurements.json`)

| | STEP | STL |
|---|---:|---:|
| sloped wall, distance from the screw axis at the floor | 1.72 mm | 1.73 mm |
| sloped wall, 1 mm out from the floor | 2.17 mm | 2.17 mm |
| other side of the bore, 1 mm out from the floor | 3.01 mm | 3.00 mm |
| M3 SHCS head radius (Ø5.5) | 2.75 mm | |
| distance out from the floor where the sloped wall reaches 2.75 mm | 2.27 mm | |

Overlap per screw, 7.49 mm³ as placed in the assembly, split at the floor plane:
- 5.38 mm³ beyond the floor: the sloped wall cutting into the head (the finding itself).
- 2.12 mm³ in the 0.16 mm band between the floor and the head, all the way round: the assembly places the head slightly into the floor, which is likely just how the screw was positioned.
- With the head moved out onto the floor (0.165 mm), the overlap is 5.19 mm³, all of it the wedge (`scripts/screw_backout.py`; for the -x screw the kernel reports contact at exactly that position, because the head's face then lies in the floor's plane, so that one value is not usable).

The sloped side is the counterbore's support-free roof, so it has a purpose: the fix is to start the slope above the head, not to remove it. The head has to stand about 2.3 mm proud of the floor before it clears the slope; at that point the screw only just engages the heat-set insert in Tap_Upper (overlap with the insert 0.058 mm³, down from 1.414 as placed).

## Reproduce without compair (FreeCAD, free)

1. Download `VORON_Tap_R8.step` from the link above.
2. In FreeCAD 1.x: File → Import, choose the file. In the tree, under X_Carriage → X Carriage Front, find `Tap_Front` (the largest of the three bodies with that name, about 13,979 mm³) and `M3x20 SHCS v3 (1)` (two of them, the diagonal screws).
3. Select that `Tap_Front` body, then Ctrl-click one `M3x20 SHCS v3 (1)`. Part workbench → Part → Boolean → Intersection.
4. Select the new `Common` and open View → Panels → Python console. Type `App.ActiveDocument.ActiveObject.Shape.Volume`. It prints about 7.49 (mm³). The other screw gives the same.
5. To see the cut: the +x screw's axis runs through (18.705, 20.863, 62.004) mm along (0, 0.766, 0.643), which lies in the plane x = 18.705. Select `Tap_Front` and the screw, Part → Cross-sections → Plane YZ, Position 18.705. In the section, the counterbore wall on its sloped side starts about 1.7 mm from the axis at the floor; the head's edge is 2.75 mm from it.
6. Same check on the printed part: open `Tap_Front_r8.stl` in any mesh tool and section the diagonal counterbore through its centre. The pocket has the same sloped side.

I ran steps 2–4 with FreeCAD 26.3 from a script (same import, same boolean): 7.4937 and 7.4939 mm³ for the two screws, and the screw centre in step 5 comes from that run. The wall distances in the table come from my section script (below) on both the STEP and the STL, and match a second, separate measurement script (`results/real/voron-tap-front-checks.txt`); I did not measure them in FreeCAD's GUI.

## Reproduce with compair

```bash
compair analyze VORON_Tap_R8.step
```

lists `Tap_Front` × `M3x20 SHCS v3 (1):1` and `:2` as interference, 7.494 mm³ each. The images and the measurements in `measurements.json` come from:

```bash
workers/geometry/.venv/bin/python scripts/render_section.py VORON_Tap_R8.step Tap_Front_r8.stl \
  "X Carriage Front:1 / Tap_Front:1" "X Carriage Front:1 / M3x20 SHCS v3 (1):1" results/real/evidence/voron-tap-86 CAD/VORON_Tap_R8.step
```

## History

Same overlap in r1 (7.493 mm³), r6 and R8 (7.494 mm³).

## Comment (drag the two PNGs into the comment box where marked)

> I think I can see why in the CAD. In CAD/VORON_Tap_R8.step the sloped side of each diagonal counterbore in Tap_Front cuts into the M3x20 head: with the head on the counterbore floor, the head and the Front overlap by about 5.2 mm³ per screw, and it has been the same since r1.
>
> Here is a cut through the +x screw's axis (grey Tap_Front, blue the screw, red where the wall cuts into the head):
>
> [section-step.png]
>
> The counterbore is fine on one side (3.0 mm from the axis), but on the other side the wall is the sloped support-free roof, and the slope starts right at the floor: about 1.7 mm from the axis at the floor and 2.2 mm a millimetre out, where the head needs 2.75 mm. The slope only reaches 2.75 mm about 2.3 mm out from the floor, so the screw has to stand that far proud before the head clears, and by then it only just engages the insert in Tap_Upper, which fits what you're seeing. The published Tap_Front_r8.stl has the same pocket:
>
> [section-stl.png]
>
> Keeping the slope (it's what makes the pocket printable) but starting it about 3 mm out from the floor, above the head, should let the screw seat. (The assembly also places the head about 0.16 mm into the floor, the thin amber band in the picture; that's probably just how the screw was positioned, and it isn't the problem.)
>
> To check it without any extra tools: import the STEP in FreeCAD, select the large Tap_Front body and one M3x20 SHCS v3 (1), Part → Boolean → Intersection; the result is about 7.5 mm³ with the screw where the assembly places it (5.2 of that is the wedge, the rest the 0.16 mm band at the floor). The screw axis lies in the plane x = 18.705, so Part → Cross-sections → Plane YZ at 18.705 shows the cut above.
