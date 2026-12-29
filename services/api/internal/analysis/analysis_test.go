package analysis

import (
	"testing"

	"github.com/Leo-Zh9/compair/services/api/internal/graph"
)

func occ(id, g string, x float64) Occ {
	w := graph.Identity
	w[3] = x
	return Occ{ID: id, Geometry: g, World: w}
}

func TestPairKeyDependsOnRelativePlacementOnly(t *testing.T) {
	v := Versions{Interference: "2", LinTol: 1e-4, VolTol: 1e-3}
	k1 := PairKey(v, occ("a", "g1", 0), occ("b", "g2", 5)).Key
	k2 := PairKey(v, occ("a", "g1", 100), occ("b", "g2", 105)).Key
	if k1 != k2 {
		t.Fatal("moving both parts together must keep the key")
	}
	if PairKey(v, occ("a", "g1", 0), occ("b", "g2", 6)).Key == k1 {
		t.Fatal("moving one part must change the key")
	}
	if PairKey(v, occ("b", "g2", 5), occ("a", "g1", 0)).Key != k1 {
		t.Fatal("pair order must not matter")
	}
	v.Interference = "3"
	if PairKey(v, occ("a", "g1", 0), occ("b", "g2", 5)).Key == k1 {
		t.Fatal("a new algorithm version must change the key")
	}
}

func TestSweepAndPruneMatchesExhaustiveOverlaps(t *testing.T) {
	var os []Occ
	for i := 0; i < 40; i++ {
		o := occ(string(rune('a'+i)), "g", float64(i)*3)
		o.Box = [6]float64{float64(i) * 3, 0, 0, float64(i)*3 + 4, 1, 1}
		os = append(os, o)
	}
	want := 0
	for _, c := range Exhaustive(os) {
		if overlap(os[c.A].Box, os[c.B].Box, 1e-4) {
			want++
		}
	}
	if got := len(SweepAndPrune(os, 1e-4)); got != want {
		t.Fatalf("sweep and prune found %d pairs, exhaustive overlap test %d", got, want)
	}
}
