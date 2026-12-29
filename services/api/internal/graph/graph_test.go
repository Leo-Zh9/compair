package graph

import (
	"math"
	"testing"

	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
)

func at(x float64) [16]float64 { return [16]float64{1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1} }

// frame -> 2 x bracket -> (plate, 4 x bolt): one bolt definition, eight occurrences.
func bracketFrame() *extraction.Extraction {
	e := &extraction.Extraction{Roots: []string{"frame"}}
	for _, d := range []extraction.Definition{{Key: "frame", Kind: "assembly"}, {Key: "bracket", Kind: "assembly"},
		{Key: "plate", Kind: "part", Geometry: "g-plate"}, {Key: "bolt", Kind: "part", Geometry: "g-bolt"}} {
		e.Definitions = append(e.Definitions, d)
	}
	add := func(k, p, c string, x float64) {
		e.Instances = append(e.Instances, extraction.Instance{Key: k, Parent: p, Child: c, Transform: at(x)})
	}
	add("i0", "bracket", "plate", 0)
	for i, k := range []string{"i1", "i2", "i3", "i4"} {
		add(k, "bracket", "bolt", float64(5+10*i))
	}
	add("i5", "frame", "bracket", 0)
	add("i6", "frame", "bracket", 100)
	return e
}

func TestQuantitiesMultiplyThroughSharedSubassemblies(t *testing.T) {
	a, err := New(bracketFrame())
	if err != nil {
		t.Fatal(err)
	}
	q := a.Quantities()
	if q["bolt"] != 8 || q["plate"] != 2 || q["bracket"] != 2 {
		t.Fatalf("quantities %v", q)
	}
	occ, _ := a.Occurrences(100)
	if len(occ) != 1+2+2*5 {
		t.Fatalf("%d occurrences", len(occ))
	}
	for _, o := range occ {
		if o.ID() == "i6/i4" && o.World.Translation()[0] != 135 {
			t.Fatalf("world x %v, want 135", o.World.Translation()[0])
		}
	}
}

func TestCycleRejected(t *testing.T) {
	e := bracketFrame()
	e.Instances = append(e.Instances, extraction.Instance{Key: "loop", Parent: "bracket", Child: "frame", Transform: at(0)})
	if _, err := New(e); err == nil {
		t.Fatal("cyclic assembly accepted")
	}
}

func TestContentHashIgnoresNamesButNotPlacement(t *testing.T) {
	a, _ := New(bracketFrame())
	h0 := a.ContentHashes()["frame"]
	e := bracketFrame()
	e.Definitions[1].Name = "renamed"
	b, _ := New(e)
	if b.ContentHashes()["frame"] != h0 {
		t.Fatal("rename changed the content hash")
	}
	e = bracketFrame()
	e.Instances[1].Transform = at(6)
	c, _ := New(e)
	if c.ContentHashes()["frame"] == h0 || c.ContentHashes()["plate"] != a.ContentHashes()["plate"] {
		t.Fatal("moved bolt must change the frame hash and leave the plate hash alone")
	}
}

func TestRotationAngleOfSmallAndLargeTurns(t *testing.T) {
	turn := func(a float64) Mat {
		m := Identity
		m[0], m[1], m[4], m[5] = math.Cos(a), -math.Sin(a), math.Sin(a), math.Cos(a)
		return m
	}
	for _, want := range []float64{0, 1e-9, 1e-6, 0.5, 3, math.Pi} {
		if got := RotationAngle(Identity, turn(want)); math.Abs(got-want) > 1e-12 {
			t.Errorf("got %g, want %g", got, want)
		}
	}
	rounded := Identity
	rounded[0], rounded[5], rounded[10] = 1-5e-11, 1-5e-11, 1-5e-11
	if got := RotationAngle(Identity, rounded); got > 1e-9 {
		t.Errorf("rounding looks like a turn of %g", got)
	}
}
