# Native CAD coordinate precision controls

Generated specifically for Compair (not third-party geometry) with Python OCP 7.8.1.1, using BRepPrimAPI_MakeBox and native STEP, IGES B-rep and BREP writers. All lengths are in mm. The analytic truth is a 10 × 10 × 10 box, an edited 10.02 × 10 × 10 box (+X face only), and, at positive far origin, a rigid +0.25 mm X translation. All source coordinates are exact to the printed precision, rather than derived from Compair's results. Offsets are 0 and ±1,000,000 mm.

`python generate.py` regenerates these files plus translation controls for the other offsets, using installed OCP. Writer headers may contain timestamps. The regression runner does not depend on Python or OCP.
