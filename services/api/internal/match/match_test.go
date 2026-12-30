package match

import (
	"fmt"
	"testing"

	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
	"github.com/Leo-Zh9/compair/services/api/internal/graph"
)

type part struct {
	name   string
	size   [3]float64
	volume float64
	middle [3]float64 // in the model
	origin [3]float64 // of the part, from its middle
	places []float64  // further along x
}

func assembly(t *testing.T, parts ...part) *graph.Assembly {
	t.Helper()
	e := &extraction.Extraction{Roots: []string{"root"}, Definitions: []extraction.Definition{{Key: "root", Name: "probe", Kind: "assembly"}}}
	for i, p := range parts {
		props := &extraction.Props{Volume: p.volume, Area: 2 * (p.size[0]*p.size[1] + p.size[1]*p.size[2] + p.size[2]*p.size[0]), Dims: p.size,
			PrincipalMoments: [3]float64{p.volume, p.volume, p.volume}, Faces: 20, Edges: 60, D2: []float64{p.volume, 1}}
		at := graph.Identity
		for r := range 3 {
			props.BBox[r], props.BBox[r+3] = -p.size[r]/2-p.origin[r], p.size[r]/2-p.origin[r]
			at[r*4+3] = p.middle[r] + p.origin[r]
		}
		key := fmt.Sprint("d", i)
		e.Definitions = append(e.Definitions, extraction.Definition{Key: key, Name: p.name, Kind: "part", SourceID: p.name, Geometry: fmt.Sprint(p.name, p.size, p.volume, "-geometry"), Props: props})
		for j, x := range append([]float64{0}, p.places...) {
			to := at
			to[3] += x
			e.Instances = append(e.Instances, extraction.Instance{Key: fmt.Sprint("i", i, "-", j), Parent: "root", Child: key, Name: key, Transform: to})
		}
	}
	a, err := graph.New(e)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

// A part can get another name, another origin and an edit in one revision. Its place then tells that it is
// the same part. A replacement in that place is another part.
func TestPlaceTellsARenamedPart(t *testing.T) {
	old := part{name: "Front_Body", size: [3]float64{58, 12, 70}, volume: 30000, middle: [3]float64{5, 40, 9}}
	with := func(edit func(*part)) part {
		p := old
		p.name, p.origin, p.size[0], p.volume = "Tap_Cover", [3]float64{-58, 3, 0}, 59, 33500
		edit(&p)
		return p
	}
	edited := with(func(*part) {})
	for _, c := range []struct {
		name       string
		base, head []part
		want       string
	}{
		{"renamed, edited and with a new origin", []part{old}, []part{edited}, "matched"},
		{"somewhere else", []part{old}, []part{with(func(p *part) { p.middle[0] += 40 })}, "removed"},
		{"a longer one", []part{old}, []part{with(func(p *part) { p.size[2], p.volume = 90, 39000 })}, "removed"},
		{"another shape in the same box", []part{old}, []part{with(func(p *part) { p.volume = 6000 })}, "removed"},
		{"two that fit", []part{old}, []part{edited, with(func(p *part) { p.name = "Cover_Tap" })}, "ambiguous"},
		{"repeated parts", []part{with(func(p *part) { *p = old; p.places = []float64{200} })},
			[]part{with(func(p *part) { p.places = []float64{200} })}, "removed"},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := ""
			for _, d := range Match(assembly(t, c.base...), assembly(t, c.head...), Combined).Defs {
				if d.Base == "d0" {
					got = d.Status
					t.Log(d)
				}
			}
			if got != c.want {
				t.Errorf("%s, want %s", got, c.want)
			}
		})
	}
}
