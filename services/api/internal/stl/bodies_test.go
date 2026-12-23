package stl

import "testing"

func TestBodies(t *testing.T) {
	box := func(size, at float64) Mesh {
		return moved(block(vec{size, size, size}, 0, 0, 0), func(p vec) vec { return vec{p[0] + at, p[1] + at, p[2] + at} })
	}
	join := func(ms ...Mesh) (all Mesh) {
		for _, m := range ms {
			all = append(all, m...)
		}
		return all
	}
	for name, c := range map[string]struct {
		m    Mesh
		want int
	}{
		"one":             {box(9, 0), 1},
		"three":           {join(box(9, 0), box(9, 20), box(2, 40)), 3},
		"with a cavity":   {join(box(9, 0), box(2, 3).flipped(1)), 1},
		"cavity and part": {join(box(2, 3).flipped(1), box(9, 0), box(9, 20)), 2},
	} {
		if got := New(c.m).Bodies(); got != c.want {
			t.Errorf("%s: %d bodies, not %d", name, got, c.want)
		}
	}
}
