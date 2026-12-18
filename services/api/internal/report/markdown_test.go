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
