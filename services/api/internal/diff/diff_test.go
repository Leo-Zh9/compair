package diff

import (
	"encoding/json"
	"testing"

	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
	"github.com/Leo-Zh9/datum/services/api/internal/graph"
	"github.com/Leo-Zh9/datum/services/api/internal/match"
)

type allDifferent struct{}

func (allDifferent) Compare(pairs []GeomPair) (map[GeomPair]GeomResult, error) {
	out := map[GeomPair]GeomResult{}
	for _, p := range pairs {
		out[p] = GeomResult{State: "different"}
	}
	return out, nil
}

// changesFor compares two revisions of an assembly in which one part changed shape
// and another turned by 90 degrees. v is both the size of the first and the position
// of the second. It returns the before and after values as they appear in the JSON.
func changesFor(t *testing.T, before, after [3]float64) (size, position [2]string) {
	t.Helper()
	revision := func(geometry string, area float64, v [3]float64, turned bool) *graph.Assembly {
		m := graph.Identity
		if turned {
			m[0], m[1], m[4], m[5] = 0, -1, 1, 0
		}
		m[3], m[7], m[11] = v[0], v[1], v[2]
		a, err := graph.New(&extraction.Extraction{Roots: []string{"root"}, Definitions: []extraction.Definition{
			{Key: "root", Name: "assembly", Kind: "assembly"},
			{Key: "flange", Name: "flange", Kind: "part", Geometry: geometry, Props: &extraction.Props{Area: area, Dims: v}},
			{Key: "bracket", Name: "bracket", Kind: "part", Geometry: "bracket-geometry", Props: &extraction.Props{}},
		}, Instances: []extraction.Instance{
			{Key: "e1", Parent: "root", Child: "flange", Name: "flange", Transform: graph.Identity},
			{Key: "e2", Parent: "root", Child: "bracket", Name: "bracket", Transform: m},
		}})
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	b, h := revision("flange-geometry-1", 100, before, false), revision("flange-geometry-2", 101, after, true)
	r, err := Compute(b, h, match.Match(b, h, match.Combined), allDifferent{})
	if err != nil {
		t.Fatal(err)
	}
	text := func(v any) string {
		out, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}
	for _, c := range r.Changes {
		switch c.Category {
		case GeometryModified:
			old, next := c.Before.(map[string]any), c.After.(map[string]any)
			if old["area_mm2"] == next["area_mm2"] {
				t.Fatal("the area change is missing")
			}
			size = [2]string{text(old["dims_mm"]), text(next["dims_mm"])}
		case PositionModified:
			position = [2]string{text(c.Before), text(c.After)}
		}
	}
	return size, position
}

func TestMeasurementNoiseIsNotReported(t *testing.T) {
	for _, c := range []struct {
		name          string
		before, after [3]float64
		want          [2]string
	}{
		{"noise", [3]float64{40.00000004, 70, 120}, [3]float64{40.0000001, 70, 120.0000002}, [2]string{"[40,70,120]", "[40,70,120]"}},
		{"noise across a rounding boundary", [3]float64{1.00004, 2.0000004, 3}, [3]float64{1.00009, 2.0000006, 3}, [2]string{"[1.00004,2,3]", "[1.00004,2,3]"}},
		{"noise around zero", [3]float64{-1e-9, 0, 1e-9}, [3]float64{1e-9, -1e-9, 0}, [2]string{"[0,0,0]", "[0,0,0]"}},
		{"noise far from the origin", [3]float64{1e6, -1e6, 1e6}, [3]float64{1e6 + 5e-5, -1e6 - 5e-5, 1e6}, [2]string{"[1000000,-1000000,1000000]", "[1000000,-1000000,1000000]"}},
		{"real change beside noise", [3]float64{40, 70, 120}, [3]float64{40.0000001, 70, 120.001}, [2]string{"[40,70,120]", "[40,70,120.001]"}},
		{"fractions of an inch", [3]float64{0.396875, 0.79375, 25.4}, [3]float64{0.79375, 0.79375, 25.4}, [2]string{"[0.396875,0.79375,25.4]", "[0.79375,0.79375,25.4]"}},
	} {
		size, position := changesFor(t, c.before, c.after)
		if size != c.want {
			t.Errorf("%s: size %v, want %v", c.name, size, c.want)
		}
		if position != c.want {
			t.Errorf("%s: position %v, want %v", c.name, position, c.want)
		}
	}
}
