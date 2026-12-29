package report

import (
	"strings"
	"testing"

	"github.com/Leo-Zh9/compair/services/api/internal/diff"
)

func TestDimensionChanges(t *testing.T) {
	props := func(x float64) map[string]any {
		return map[string]any{"dims_mm": [3]float64{x, 45, 45}, "volume_mm3": x * 45 * 45, "faces": 6}
	}
	c := diff.Change{Category: diff.GeometryModified, Before: props(200), After: props(280.5)}
	if got := detail(c); !strings.HasPrefix(got, "size 200 x 45 x 45 → 280.5 x 45 x 45 mm, volume ") {
		t.Fatal(got)
	}
	c.After = props(200)
	if got := detail(c); strings.Contains(got, "size ") {
		t.Fatal(got)
	}
}

func TestShapeDetailNamesOnlyWhatChanged(t *testing.T) {
	props := func(volume float64, faces int) map[string]any {
		return map[string]any{"dims_mm": [3]float64{1, 2, 3}, "volume_mm3": volume, "faces": faces}
	}
	for want, c := range map[string]diff.Change{
		"replaced by its mirror image, or a feature moved to the mirrored place": {Before: props(10, 6), After: props(10, 6), Evidence: map[string]any{"mirrored": true}},
		"reshaped":               {Before: props(10, 6), After: props(10, 6)},
		"faces 6 → 7":            {Before: props(10, 6), After: props(10, 7)},
		"volume 10.0 → 12.5 mm³": {Before: props(10, 6), After: props(12.5, 6)},
		"volume 10.000 → 10.001 mm³, faces 6 → 7": {Before: props(10, 6), After: props(10.001, 7)},
		"volume 10.0 → 9.0 mm³, faces 6 → 5":      {Before: props(10, 6), After: props(9, 5)},
	} {
		c.Category = diff.GeometryModified
		if got := detail(c); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}

func TestUnfinishedShapeCheckSaysSo(t *testing.T) {
	c := diff.Change{Category: diff.GeometryUnknown, Evidence: map[string]any{diff.TimedOut: true}}
	if got := detail(c); !strings.Contains(got, "ran out of time") {
		t.Error(got)
	}
	c.Evidence = map[string]any{diff.Rounding: 0.00229970}
	if got := detail(c); got != "same shape to within the rounding of the files (0.0023 mm), so a smaller edit would not show" {
		t.Error(got)
	}
	c.Evidence = map[string]any{"reason": "boolean errors"}
	if got := detail(c); strings.Contains(got, "time") || strings.Contains(got, "rounding") {
		t.Error(got)
	}
}

func TestShiftWithoutOtherChanges(t *testing.T) {
	render := func(r *diff.Report) string {
		var out strings.Builder
		Markdown(&out, "base → head", r)
		return out.String()
	}
	const none = "No changes detected within supported checks."
	const only = "No other changes detected within supported checks."
	if got := render(&diff.Report{}); !strings.Contains(got, none) || strings.Contains(got, only) {
		t.Fatal(got)
	}
	r := &diff.Report{Registration: &diff.Registration{TranslationMM: [3]float64{100, -1e-11, 0}, RotationDeg: 30, Agreeing: 14, Of: 14}}
	got := render(r)
	for _, want := range []string{"14 of 14", "(100.000, 0.000, 0.000) mm, 30.000°", only} {
		if !strings.Contains(got, want) {
			t.Errorf("%q is missing from: %s", want, got)
		}
	}
	if strings.Contains(got, none) || strings.Contains(got, "below") {
		t.Error(got)
	}
	r.Registration.Agreeing = 12
	if got := render(r); !strings.Contains(got, "12 of 14") || strings.Contains(got, only) || strings.Contains(got, none) {
		t.Error(got)
	}
	r.Changes = []diff.Change{{Category: diff.PositionModified, Name: "carriage"}}
	r.Counts = map[string]int{diff.PositionModified: 1}
	got = render(r)
	if !strings.Contains(got, "(100.000, 0.000, 0.000) mm, 30.000°") || !strings.Contains(got, "moves below are relative to it.") ||
		!strings.Contains(got, "| `carriage` |") || strings.Contains(got, only) {
		t.Error(got)
	}
}

func TestSpinsAreNotCalledUnchanged(t *testing.T) {
	for _, shift := range []*diff.Registration{nil, {TranslationMM: [3]float64{100, 0, 0}, Agreeing: 6, Of: 6}} {
		var out strings.Builder
		Markdown(&out, "base → head", &diff.Report{Registration: shift, SymmetricSpins: 1})
		if got := out.String(); !strings.Contains(got, "1 part occurrence only turned about its own axis") || strings.Contains(got, "No other changes") ||
			strings.Contains(got, "No changes") || strings.Contains(got, "whole model") != (shift != nil) {
			t.Error(got)
		}
	}
}

func TestMovesSayWhatTheyAreMeasuredAgainst(t *testing.T) {
	r := &diff.Report{Changes: []diff.Change{{Category: diff.PositionModified, Name: "bracket",
		Evidence: map[string]any{"world_translation_mm": 100.0, "world_rotation_deg": 0.0}}}}
	for want, shift := range map[string]*diff.Registration{
		"moved 100.000 mm, turned 0.000° (in world space)":                    nil,
		"moved 100.000 mm, turned 0.000° (relative to the rest of the model)": {TranslationMM: [3]float64{100, 0, 0}},
	} {
		r.Registration = shift
		var out strings.Builder
		if Markdown(&out, "base → head", r); !strings.Contains(out.String(), want) {
			t.Errorf("%q is missing from: %s", want, out.String())
		}
	}
}

func TestSmallMoveIsNotCalledZero(t *testing.T) {
	for angle, want := range map[float64]string{0: "moved less than 0.001 mm, turned less than 0.001°", 90: "moved 0.000 mm, turned 90.000°"} {
		c := diff.Change{Category: diff.PositionModified, Evidence: map[string]any{"world_translation_mm": 0.0001, "world_rotation_deg": angle}}
		if got := detail(c); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}

func TestReframedPlacementsInAModelThatMoved(t *testing.T) {
	r := &diff.Report{Reframed: 2, Changes: []diff.Change{{Category: diff.PositionModified, Name: "bracket",
		Evidence: map[string]any{"world_translation_mm": 1.0, "world_rotation_deg": 0.0}}}}
	const world = "nothing moved in world space"
	for want, shift := range map[string]*diff.Registration{
		world: nil,
		"nothing moved relative to the rest of the model": {TranslationMM: [3]float64{100, 0, 0}},
	} {
		r.Registration = shift
		var out strings.Builder
		if Markdown(&out, "base → head", r); !strings.Contains(out.String(), want) || strings.Contains(out.String(), world) != (shift == nil) {
			t.Errorf("%q is missing from: %s", want, out.String())
		}
	}
}

func TestNamesFromTheFileStayText(t *testing.T) {
	const name = "a|b`\n\n![x](https://example.com/x.png)<img src=x>\r::error::x"
	const want = "`a\\|b   ![x](https://example.com/x.png)<img src=x> ::error::x`"
	r := &diff.Report{
		Changes: []diff.Change{
			{Category: diff.Removed, Name: name},
			{Category: diff.MetadataChanged, Name: name, Field: "name", Before: name, After: name},
			{Category: diff.HierarchyChanged, Name: name, Before: name, After: name},
		},
		BOM:         []diff.BOMLine{{Name: name, Delta: 1}},
		GeometryBOM: []diff.BOMLine{{Name: name, Delta: 1}},
		Impacted:    []diff.Impact{{Name: name, Because: []string{name, name}}},
	}
	var out strings.Builder
	Markdown(&out, "base → head", r)
	if n := strings.Count(out.String(), want); n != 11 {
		t.Errorf("%d names are literal text, not 11", n)
	}
	if rest := strings.ReplaceAll(out.String(), want, ""); strings.ContainsAny(rest, "![<`") || strings.Contains(rest, "::") {
		t.Error(rest)
	}
	if got := Code(strings.Repeat("ä", 400)); got != "`"+strings.Repeat("ä", 299)+"…`" {
		t.Error(got)
	}
	if got := Code("\n`"); got != "—" {
		t.Error(got)
	}
}

func TestTheOnlyPartTurnedOver(t *testing.T) {
	evidence := map[string]any{"world_translation_mm": 0.507, "world_rotation_deg": 180.0}
	r := &diff.Report{Changes: []diff.Change{{Category: diff.PositionModified, Level: "definition", Name: "plate", Evidence: evidence}}}
	const note = "turned 180.000° (in world space). The shape is the same after this turn. It can also mean that a hole or other feature moved, for example to the mirrored place |"
	for _, same := range []bool{false, true} {
		if same {
			evidence["same_shape_after_turn"] = true
		}
		var out strings.Builder
		if Markdown(&out, "base → head", r); strings.Contains(out.String(), note) != same ||
			!strings.Contains(out.String(), map[bool]string{false: "| `plate` | moved 0.507 mm, turned", true: "| `plate` | moved 0.507 mm at its centre, turned"}[same]) {
			t.Error(out.String())
		}
	}
	var out strings.Builder
	if err := CSV(&out, r); err != nil || !strings.Contains(out.String(), `position_modified,definition,plate,,,"moved 0.507 mm at its centre, turned 180.000°"`) {
		t.Error(out.String(), err)
	}
	r.Changes[0].Before, r.Changes[0].After = [3]float64{0, 0, 0}, [3]float64{30, 0, 0}
	out.Reset()
	if err := CSV(&out, r); err != nil || !strings.Contains(out.String(), "plate,,[0 0 0],[30 0 0]") {
		t.Error(out.String(), err)
	}
}

func TestFacesThatAreNotDrawn(t *testing.T) {
	r := &diff.Report{Remarks: []diff.Remark{{Kind: "left_out", Text: "The 3D view leaves out 12 faces."}}}
	for range 12 {
		r.Undrawn = append(r.Undrawn, diff.Undrawn{Name: "gear <b>|", Base: 1, Head: 2})
	}
	for _, changes := range [][]diff.Change{nil, {{Category: diff.Added, Name: "bolt"}}} {
		r.Changes = changes
		var out strings.Builder
		Markdown(&out, "base → head", r)
		want := "\n\nThe 3D view leaves out 12 faces.\n\n- `gear <b>\\|`: 2\n"
		if got := out.String(); !strings.Contains(got, want) || strings.Count(got, "gear") != 10 || !strings.HasSuffix(got, "\n- and 2 more\n") {
			t.Error(got)
		}
	}
}

func TestHoleShiftAndCanonicalLabels(t *testing.T) {
	r := &diff.Report{
		Counts: map[string]int{diff.GeometryModified: 1, diff.GeometryUnknown: 1, diff.UnresolvedIdentity: 1},
		Changes: []diff.Change{
			{Category: diff.GeometryModified, Name: "Plate", Evidence: map[string]any{
				"holes": []any{map[string]any{"change": "moved", "diameter_mm": 5.0, "distance_mm": 2.0}},
			}},
			{Category: diff.GeometryUnknown, Name: "ring", Evidence: map[string]any{diff.TimedOut: true}},
			{Category: diff.UnresolvedIdentity, Name: "pin"},
		},
	}
	var out strings.Builder
	Markdown(&out, "base → head", r)
	for _, want := range []string{"1 reshaped, 1 shape inconclusive, 1 match inconclusive", "| reshaped | `Plate` | 5 mm hole moved 2 mm |", "| shape inconclusive | `ring` | the shape check ran out of time", "| match inconclusive | `pin` |"} {
		if !strings.Contains(out.String(), want) {
			t.Error(want, out.String())
		}
	}
	out.Reset()
	if err := CSV(&out, r); err != nil || !strings.Contains(out.String(), "geometry_modified,,Plate") {
		t.Error(out.String(), err)
	}
}

func TestHoleDetailKeepsSmallDifferences(t *testing.T) {
	evidence := map[string]any{"holes": []any{
		map[string]any{"change": "moved", "diameter_mm": 5.0, "distance_mm": 0.0002},
		map[string]any{"change": "resized", "before_mm": 5.0001, "diameter_mm": 5.0004},
	}}
	if got, want := holeDetail(evidence), "5 mm hole moved 0.0002 mm; hole resized from 5.0001 to 5.0004 mm"; got != want {
		t.Errorf("got %q; want %q", got, want)
	}
}

func TestDifferingRemarksDoNotClaimUnchanged(t *testing.T) {
	for _, kind := range []string{"below_threshold", "not_compared", "left_out"} {
		r := &diff.Report{Remarks: []diff.Remark{{Kind: kind, Text: "Difference needs review.", Differs: true}}}
		var out strings.Builder
		Markdown(&out, "revisions", r)
		if strings.Contains(out.String(), "No changes") || !strings.Contains(out.String(), "Difference needs review.") {
			t.Error(out.String())
		}
	}
}

func TestDistinctGeometryBOMRemains(t *testing.T) {
	r := &diff.Report{Changes: []diff.Change{{Category: diff.Added, Name: "bolt"}},
		BOM:         []diff.BOMLine{{Name: "bolt", BaseQty: 1, HeadQty: 2, Delta: 1}},
		GeometryBOM: []diff.BOMLine{{Name: "bolt", BaseQty: 1, HeadQty: 2, Delta: 1}}}
	var out strings.Builder
	Markdown(&out, "revisions", r)
	if strings.Contains(out.String(), "Parts by geometry") {
		t.Error(out.String())
	}
	r.GeometryBOM[0].HeadQty = 3
	out.Reset()
	Markdown(&out, "revisions", r)
	if !strings.Contains(out.String(), "Parts by geometry") {
		t.Error(out.String())
	}
}

func TestNonDifferingRemarkLimitsUnchangedClaim(t *testing.T) {
	var out strings.Builder
	r := &diff.Report{Remarks: []diff.Remark{{Kind: "left_out", Text: "Some shapes were not checked."}}}
	Markdown(&out, "revisions", r)
	if !strings.Contains(out.String(), "No listed changes; see the notes below.") || strings.Contains(out.String(), "No changes") ||
		!strings.Contains(out.String(), "Some shapes were not checked.") {
		t.Error(out.String())
	}
	r.Registration = &diff.Registration{TranslationMM: [3]float64{10, 0, 0}, Agreeing: 1, Of: 1}
	out.Reset()
	Markdown(&out, "revisions", r)
	if strings.Contains(out.String(), "No other changes") || !strings.Contains(out.String(), "Some shapes were not checked.") {
		t.Error(out.String())
	}
}
