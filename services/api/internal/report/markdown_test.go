package report

import (
	"strings"
	"testing"

	"github.com/Leo-Zh9/datum/services/api/internal/diff"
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

func TestShiftWithoutOtherChanges(t *testing.T) {
	render := func(r *diff.Report) string {
		var out strings.Builder
		Markdown(&out, "base → head", r)
		return out.String()
	}
	const none = "No changes found."
	const only = "There are no other changes."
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
		!strings.Contains(got, "| carriage |") || strings.Contains(got, only) {
		t.Error(got)
	}
}
