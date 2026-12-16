I think I can see why in the CAD. In CAD/VORON_Tap_R8.step the sloped side of each diagonal counterbore in Tap_Front cuts into the M3x20 head: with the head on the counterbore floor, the head and the Front overlap by about 5.2 mm³ per screw, and it has been the same since r1.

Here is a cut through the +x screw's axis (grey Tap_Front, blue the screw, red where the wall cuts into the head):

[section-step.png]

The counterbore is fine on one side (3.0 mm from the axis), but on the other side the wall is the sloped support-free roof, and the slope starts right at the floor: about 1.7 mm from the axis at the floor and 2.2 mm a millimetre out, where the head needs 2.75 mm. The slope only reaches 2.75 mm about 2.3 mm out from the floor, so the screw has to stand that far proud before the head clears, and by then it only just engages the insert in Tap_Upper, which fits what you're seeing. The published Tap_Front_r8.stl has the same pocket:

[section-stl.png]

Keeping the slope (it's what makes the pocket printable) but starting it about 3 mm out from the floor, above the head, should let the screw seat. (The assembly also places the head about 0.16 mm into the floor, the thin amber band in the picture; that's probably just how the screw was positioned, and it isn't the problem.)

To check it without any extra tools: import the STEP in FreeCAD, select the large Tap_Front body and one M3x20 SHCS v3 (1), Part → Boolean → Intersection; the result is about 7.5 mm³ with the screw where the assembly places it (5.2 of that is the wedge, the rest the 0.16 mm band at the floor). The screw axis lies in the plane x = 18.705, so Part → Cross-sections → Plane YZ at 18.705 shows the cut above.
