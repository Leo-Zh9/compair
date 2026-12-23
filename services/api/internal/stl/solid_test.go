package stl

import (
	"math"
	"math/rand/v2"
	"testing"
	"time"
)

const tol = 0.15

// block is a box with its corner at 0 and, when hole is not 0, a square hole of that size through z.
func block(size vec, hole, x, y float64) (m Mesh) {
	quad := func(a, b, c, d vec) { m = append(m, tri{a, b, c}, tri{a, c, d}) }
	ring := func(x0, y0, x1, y1, z float64) [4]vec {
		return [4]vec{{x0, y0, z}, {x1, y0, z}, {x1, y1, z}, {x0, y1, z}}
	}
	low, high := ring(0, 0, size[0], size[1], 0), ring(0, 0, size[0], size[1], size[2])
	inLow := ring(x-hole/2, y-hole/2, x+hole/2, y+hole/2, 0)
	inHigh := ring(x-hole/2, y-hole/2, x+hole/2, y+hole/2, size[2])
	for i := range low {
		j := (i + 1) % 4
		quad(low[i], low[j], high[j], high[i])
		if hole > 0 {
			quad(inLow[j], inLow[i], inHigh[i], inHigh[j])
			quad(high[i], high[j], inHigh[j], inHigh[i])
			quad(low[j], low[i], inLow[i], inLow[j])
		}
	}
	if hole == 0 {
		quad(high[0], high[1], high[2], high[3])
		quad(low[3], low[2], low[1], low[0])
	}
	return m
}

func moved(m Mesh, f func(vec) vec) Mesh {
	out := make(Mesh, len(m))
	for i, t := range m {
		out[i] = tri{f(t[0]), f(t[1]), f(t[2])}
	}
	return out
}

// turned is the mesh as somebody would put it on the print bed.
func turned(m Mesh) *Solid {
	s, c := math.Sincos(0.7)
	return New(moved(m, func(p vec) vec {
		p = vec{c*p[0] - s*p[1] + 40, s*p[0] + c*p[1] - 9, p[2]}
		return vec{p[0], c*p[1] - s*p[2], s*p[1] + c*p[2]}
	}))
}

// disc is a round plate of flat sides, with a pin near its edge.
func disc(sides int, start float64) (m Mesh) {
	at := func(i int, r, x, z float64) vec {
		s, c := math.Sincos(start + 2*math.Pi*float64(i)/float64(sides))
		return vec{x + r*c, r * s, z}
	}
	for _, d := range []struct{ r, x, low, high float64 }{{40, 0, 0, 5}, {2, 30, 5, 9}} {
		for i := range sides {
			a, b := at(i, d.r, d.x, d.low), at(i+1, d.r, d.x, d.low)
			c, e := at(i, d.r, d.x, d.high), at(i+1, d.r, d.x, d.high)
			m = append(m, tri{a, b, e}, tri{a, e, c}, tri{{d.x, 0, d.high}, c, e}, tri{{d.x, 0, d.low}, b, a})
		}
	}
	return m
}

func TestClosed(t *testing.T) {
	m := block(vec{9, 8, 7}, 2, 4, 4)
	last := moved(m, func(p vec) vec { return p })
	last[0][0][0] += 1e-5
	zero := moved(m, func(p vec) vec { return p }) // -0 and 0 are the same place
	for i := range zero[0] {
		for c, v := range zero[0][i] {
			if v == 0 {
				zero[0][i][c] = math.Copysign(0, -1)
			}
		}
	}
	inside := New(m.flipped(1))
	for name, c := range map[string]struct {
		m      Mesh
		closed bool
	}{"whole": {m, true}, "a corner written differently": {last, true}, "with -0": {zero, true}, "a triangle is missing": {m[1:], false}} {
		if s := New(c.m); s.Closed != c.closed {
			t.Errorf("%s: closed %v", name, s.Closed)
		}
	}
	if inside.Volume < 1 || !inside.Closed {
		t.Errorf("inside out: volume %v, closed %v", inside.Volume, inside.Closed)
	}
}

// loose is n triangles that do not touch.
func loose(n int) (m Mesh) {
	for i := range n {
		x := float64(10 * i)
		m = append(m, tri{{x, 0, 0}, {x + 1, 0, 0}, {x, 1, 0}})
	}
	return m
}

func TestGaps(t *testing.T) {
	m := block(vec{60, 40, 12}, 9, 14, 10)
	s := New(append(append(Mesh{}, m[:2]...), m[4:]...)) // one wall of the hole is missing
	s.faces()
	for _, c := range []struct {
		p, on vec
		want  bool
	}{
		{vec{14, 5.5, 6}, vec{14, 5.5, 0}, true},    // on the missing wall
		{vec{14, 4, 13}, vec{14, 5.5, 12}, true},    // closest to its edge
		{vec{50, 30, 6}, vec{50, 30, 12}, false},    // somewhere else
		{vec{14, 14.5, 6}, vec{14, 14.5, 6}, false}, // on the wall opposite
	} {
		if got := s.inGap(c.p, c.on, tol); got != c.want {
			t.Errorf("%v: in the gap %v", c.p, got)
		}
	}
	// So many loose triangles took a minute. Now they count as one gap.
	start := time.Now()
	many := New(loose(50_000))
	many.faces()
	if d := time.Since(start); d > 10*time.Second || len(many.open) > maxOpen || len(many.gaps) != 1 || !many.inGap(vec{70, 0.5, 0}, vec{70, 1, 0}, tol) {
		t.Errorf("%v, %d open edges, %d gaps", d, len(many.open), len(many.gaps))
	}
}

func TestMeasures(t *testing.T) {
	m := block(vec{60, 40, 12}, 9, 14, 10)
	a, b := New(m), turned(m)
	if v, area := 60*40*12-9*9*12., 2*(60*40-9*9.)+12*(2*(60+40)+4*9.); math.Abs(a.Volume-v) > 1e-6 || math.Abs(a.Area-area) > 1e-6 {
		t.Errorf("volume %v, not %v; area %v, not %v", a.Volume, v, a.Area, area)
	}
	if math.Abs(a.Volume-b.Volume) > 1e-6 || math.Abs(a.Area-b.Area) > 1e-6 || norm(sub(a.Moments, b.Moments)) > 1e-6*a.Moments[2] {
		t.Errorf("turning changes the measures: %v %v %v, %v %v %v", a.Volume, a.Area, a.Moments, b.Volume, b.Area, b.Moments)
	}
	// Whichever way a part lies, its axes are right-handed.
	for _, size := range []vec{{1, 2, 3}, {1, 3, 2}, {2, 1, 3}, {2, 3, 1}, {3, 1, 2}, {3, 2, 1}} {
		if x := New(block(scale(size, 9), 0, 0, 0)).Axes; math.Abs(dot(x[0], cross(x[1], x[2]))-1) > 1e-9 {
			t.Errorf("%v: axes %v", size, x)
		}
	}
	// The flat sides of a round plate are closer to the middle than its corners.
	deep, want := 0.0, 40*(1-math.Cos(math.Pi/24))
	for _, d := range New(disc(24, 0)).bulge {
		deep = max(deep, d)
	}
	if math.Abs(deep-want) > 0.02*want {
		t.Errorf("a round face is %v from its triangles, not %v", deep, want)
	}
	for _, d := range a.bulge {
		if d != 0 {
			t.Fatalf("a flat face is %v from its triangles", d)
		}
	}
}

func TestNearest(t *testing.T) {
	m := disc(50, 0)
	tree := New(m).faces()
	rng := rand.New(rand.NewPCG(1, 2))
	for range 500 {
		p := vec{rng.Float64()*100 - 50, rng.Float64()*100 - 50, rng.Float64()*30 - 10}
		want := math.Inf(1)
		for _, x := range m {
			// Points all over the triangle, which are never closer than the closest one.
			for range 20 {
				u, v := rng.Float64(), rng.Float64()
				if u+v > 1 {
					u, v = 1-u, 1-v
				}
				want = min(want, norm(sub(p, add(x[0], add(scale(sub(x[1], x[0]), u), scale(sub(x[2], x[0]), v))))))
			}
			want = min(want, norm(sub(p, x.closest(p))))
		}
		d, i, at := tree.nearest(p, math.Inf(1))
		if math.Abs(d-want) > 1e-9 || math.Abs(norm(sub(p, at))-d) > 1e-9 || norm(sub(m[i].closest(p), at)) > 1e-9 {
			t.Fatalf("%v: %v at %v of triangle %d, not %v", p, d, at, i, want)
		}
		if d, _, _ := tree.nearest(p, want/2); d != want/2 {
			t.Fatalf("%v: %v is beyond the limit %v", p, d, want/2)
		}
	}
}
