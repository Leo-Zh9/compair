# Findings in real revision histories (draft)

Section 1 is posted on Voron-Tap#86 (https://github.com/VoronDesign/Voron-Tap/issues/86#issuecomment-7757268517), in the revised form in `evidence/voron-tap-86/`. Sections 2–4 have not been posted, filed or sent; they are drafts for me to decide on. Every number comes from the files in this folder, run on 2026-12-15 with equivalence algorithm version 5.

How the STL checks work: `scripts/stl_vs_step.py` pairs each STL with the STEP part whose volume, area and principal moments are closest, lines them up with rigid ICP, and measures surface deviation both ways. Points above 0.15 mm are re-measured against a 0.01 mm tessellation. On parts that agree, volume agrees within 0.01–0.07% and every point is within 0.15 mm.

## 1. Voron-Tap: the diagonal M3x20 heads do not fit their counterbores in Tap_Front

Confidence: high that the geometry is as described; medium that it is unintended.

- `compair analyze` on R8: `Tap_Front` × `M3x20 SHCS v3 (1):1` and `:2`, 7.494 mm³ each. Same in r6 (7.494) and r1 (7.493).
- The overlap is on the head, not the thread: all of it is 1.70–2.75 mm from the screw axis, inside the 3 mm head. Split at the floor plane (`evidence/voron-tap-86/`): 5.38 mm³ is the sloped wall cutting into the head, 2.12 mm³ is a 0.16 mm band where the assembly places the head into the floor all round (likely just placement). With the head on the floor, 5.19 mm³, all wedge. The section images, repro steps and the revised comment are in `evidence/voron-tap-86/README.md`, which supersedes the comment below.
- Tap_Front has a Ø3.4 through hole and a Ø6.0 counterbore with a flat floor. On one half the bore wall is a sloped B-spline surface (the support-free roof), and the slope starts inside the seated head: 2.10 mm from the axis 1 mm above the floor, 1.70 mm at the floor. The head needs 2.75 mm.
- Backing the screw out along its axis: still 0.044 mm³ at 2.0 mm out, clear at 2.5 mm (0.10 mm gap). At 2.5 mm out its engagement with the Upper's heat-set insert falls from 1.414 to 0.058 mm³; at 3 mm it no longer reaches the insert.
- `STLs/Tap_Front_r8.stl` matches the STEP part within 0.15 mm everywhere (volume +0.03%), so the printed part has the same pocket.
- Upstream: [Voron-Tap#86](https://github.com/VoronDesign/Voron-Tap/issues/86), open since 2024-07-07 with no replies, asks whether these pockets are undersized; the reporter says the screws got hard to turn and started deforming the Front. No cause given, no later commit touches it.
- Why it matters: every build does this step. Builders either crush the Front around the head or leave the screw short of the insert, which is the joint [#49](https://github.com/VoronDesign/Voron-Tap/issues/49) is about.
- Not checked: I did not open the manual PDF; the M3x20 length comes from BOM.md and the issues.

Proposed comment on #86:

> I think I can see why in the CAD. In CAD/VORON_Tap_R8.step the M3x20 SHCS heads overlap Tap_Front by 7.5 mm³ each, at the position the assembly seats them. The counterbore is Ø6.0 with a flat floor, but on one side its wall is the sloped printable roof, and that slope starts below the top of the seated head: 1 mm above the floor the wall is 2.1 mm from the screw axis, and at the floor 1.7 mm, where the head needs 2.75 mm. The screw has to stand about 2.5 mm proud before the head clears it, and at that point it barely reaches the insert in Tap_Upper. Tap_Front_r8.stl matches the STEP part within 0.15 mm, so the printed part has the same pocket. It has been the same since r1. Starting the slope above the head (about 3 mm above the floor) should let the head seat.

## 2. Voron-Tap: Tap_Upper and Tap_Front overlap where they are mated

Confidence: high that the overlap is in both STEP and STLs; low to medium that it causes #49.

- R8: Tap_Front overlaps Upper_PCB by 71.684 mm³, Upper_optical_wired by 70.986, Upper_D2HW by 69.996. r6 and r1: 84.68 mm³.
- Where: two wedge-shaped regions at x ≈ +17.9 and −17.5 mm (27.6 and 34.3 mm³, about 0.5 mm thick on average), a 0.8 × 0.8 × 11.8 mm strip (7.5 mm³) and a 2 mm³ sliver.
- The Front's locating face and the Upper's back face are parallel and touching on both sides (gap 0.000 mm). One Upper face is 1.98° off the Front face it meets; another is parallel but about 0.96 mm inside the Front.
- All three Upper variants have different part origins and give the same overlap in the same places, so it is not a misplaced component. The published STLs, placed the same way, give about 75 mm³ (point-in-mesh Monte Carlo, ±4).
- Upstream: #49, open since 2023-01-23 (the joint pulls the extruder and hotend out of plane); a maintainer replied that they see some cases; no cause named.
- Caveat: Voron designs some fits tight on purpose (Stealthburner#132: 0.025–0.05 mm), but 0.5–1 mm is far beyond that. I cannot prove it causes #49.

Proposed comment on #49:

> One thing in the CAD that could explain this. In CAD/VORON_Tap_R8.step, with Tap_Upper's back face flat against Tap_Front's locating face (as assembled in the file), the Upper still overlaps the Front by about 71 mm³: two wedge-shaped regions on the angled faces either side (x ≈ ±17.7 mm, about 0.5 mm thick on average; one Upper face is 2° off the Front face it meets, another sits about 1 mm inside it) and a 0.8 × 0.8 mm strip along one edge. All three Upper variants do the same, and the published STLs give the same overlap (about 75 mm³). r6 had 85 mm³. If those faces touch first, tightening the diagonal screws would tilt the Upper rather than close the joint. I haven't printed it to confirm, so treat it as a lead.

## 3. Stealthburner CW2.5: the assembly STEP has none of the four chain anchors

Low to medium impact.

- `CAD/Stealthburner_CW2.5_Assembly.step` (1572a42) has a `CW2.5_Cable_Chain_Anchors` sub-assembly containing only `cable_anchor_umbilical`.
- `STLs/Clockwork2.5/` has chain_anchor_2hole, _2hole_SW, _3hole and _3hole_SW. None matches any STEP part (nearest is the umbilical anchor, 8–22% off in volume).
- They changed in this release: each STL is 9–12 mm³ heavier with 8–12 mm² less area than its CW2 version, which fits #151's chamfers. The chamfered anchors exist only as STLs.
- Precedent: #112 (2023) added the missing 3-hole anchor to the CW2 assembly. No open issue about CW2.5.

Proposed issue at https://github.com/VoronDesign/Voron-Stealthburner/issues/new, title "CW2.5 assembly STEP is missing the chain anchors":

> CAD/Stealthburner_CW2.5_Assembly.step (1572a42) has a CW2.5_Cable_Chain_Anchors sub-assembly, but the only part in it is cable_anchor_umbilical. The four chain anchors in STLs/Clockwork2.5 (chain_anchor_2hole, _2hole_SW, _3hole, _3hole_SW) aren't in the STEP, and they changed in this release (the new chamfers: each STL is 9–12 mm³ heavier than its CW2 version), so the chamfered versions only exist as STLs. Same kind of gap as #112 for CW2.

## 4. Voron-Tap R8: small STEP, STL and BOM disagreements

Low impact; I would only mention (b), on [#95](https://github.com/VoronDesign/Voron-Tap/issues/95).

- (a) Belt cover: the STL is 2.74 mm thick, the STEP 3.14 mm (338.8 vs 401.5 mm³), same outline. Both came in the same commit; I can't tell which is intended.
- (b) Belt-cover nuts: BOM.md lists 3 hex nuts, the errata says 2 for the belt covers. The STEP has one on the rail screw and one on the −x belt-cover screw, none on +x, though both sides have a nut pocket in the STEP and in the STL.
- (c) Four `M3x6 BHCS v1 (1) (1)` in Tap_Center have no geometry.
- (d) Screws named M3x12 are modelled as M3x8 and the one named M3x16 as about M3x12; the docs are right, so builders are fine.

Proposed comment on #95:

> For reference, CAD/VORON_Tap_R8.step has an M3 hex nut on the −x belt cover screw but none on the +x one; both sides have a pocket in Tap_Center that a nut fits inside, in the STEP and in [a]_Tap_Center_r8.stl. So it's a nut on both sides, and the second nut is just missing from the CAD.

## 5. Stealthburner: checked, no action needed

- Latch (#24): the latch STL never changed; the RC1 STEP lagged behind it. The maintainer in #24 said the current STL matches the current CAD and the reporter had an old latch from the RC1 zip; nobody said the RC1 STEP itself was behind. I did not open the RC1 release zip.
- guidler_a: reported as #67, fixed in #73 (STL now 3,371.6 mm³).
- guidler_b: the STL stayed at 1,917.0 mm³ / 1,597.8 mm² through all of CW2 while the final CW2 STEP had 1,917.66 mm³ (area −0.38%, part of the STEP surface up to 0.57 mm from the STL). Drifted from July 2022 to the CW2.5 release in November 2026; CW2.5's STL matches its STEP. Resolved at HEAD; no issue was ever filed.
- CW2.5 STLs match the current STEP (guidlers, latch, shuttle, main bodies, motor plate, pcb_spacer, umbilical anchor, hall brackets, LED parts) within 0.01–0.03% volume and 0.15 mm.
- #154 changed only `CW2.5_motor_plate` in the STEP (15,829.0 → 15,866.1 mm³).
- `cable_cover.stl` vs STEP `Cover` (+1.6%) is `Cover` plus `Thermistor_Mount` merged: 9,110.9 + 146.8 = 9,257.7 vs 9,257.4 mm³. Not drift.

## Rejected

- CW2.5 guidler_a STL area +9.9%: a coincident face pair in the mesh (128 mm² counted twice). Volume and surface agree.
- 0.3–0.8 mm STL-only patches about 4.3 mm across inside holes (Tap Uppers, CW2 main body, motor plate, anchors), +0.02–0.05% volume each: look like printability features.
- Three Tap_Center STEP patches 2.1 mm off the STL: cause not found.
- CW2.5 latch touching a toolboard capacitor: contact only.
- New interferences in the 2022 CW2 head (guidler_a × nylon washer 38.3 mm³, latch × M3x25 3.3 mm³): that design was replaced later.
- Screws threading into plastic and overlapping part variants: modelled on purpose.

## What this exposed in compair

1. Parts with no geometry (0 faces) came out as inconclusive interference instead of being skipped. Fixed: they are skipped now.
2. Alternative variants of one part (three Tap Uppers) overlap each other and swamp the list; there is no way to mark them as alternatives.
3. The interference report gives a volume but not where the overlap is; `scripts/overlap_detail.py` fills that gap.
4. `compair analyze` is slow on real parts: 484–605 s for 58 part occurrences on CW2.
5. A part renamed and reshaped in one revision (Front_Body → Tap_Front, r6 → R8) is reported as removed plus added, with 5 unresolved identities.
