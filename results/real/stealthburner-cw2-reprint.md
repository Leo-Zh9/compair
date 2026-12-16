## Reprint list: e6cc7d7b1d → 5a2a1fd0f8

STL files in `STLs/Clockwork2` are tied to STEP parts by shape (volume within 2%, surface area within 3%), not by file name. Mirror-image parts match each other.

**Reprint (the STL changed and so did the part)**

| Part | Why | STL |
|---|---|---|
| main_body (×1) | shape changed | STLs/Clockwork2/main_body.stl |
| cable_cover_for_pcb (×1) | shape changed | STLs/Clockwork2/cable_door_for_pcb.stl |

**No reprint: the STEP caught up with an STL that did not change (the old STEP disagreed with the STL)**

| Part | Why | STL, unchanged |
|---|---|---|
| Latch (×1) | STL volume 2951.4 mm³; part before 2920.3, after 2951.1 | STLs/Clockwork2/[a]_latch.stl |

**STL looks out of date: the part changed in the STEP, the STL still has the old shape**

| Part | Why | STL |
|---|---|---|
| guidler_b (×1) | STL volume 1917.0 mm³; part before 1916.9, after 1917.6 | STLs/Clockwork2/[a]_guidler_b.stl |
| guilder_a (×1) | STL volume 3354.1 mm³; part before 3353.6, after 3371.0 | STLs/Clockwork2/[a]_guidler_a.stl |

**Changed parts with no matching STL (not printed, or the STL is missing)**

| Part | Why | STL |
|---|---|---|
| M3 Thumb Screw (1) (1) (×1) | shape changed |  |

