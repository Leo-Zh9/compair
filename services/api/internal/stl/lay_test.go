package stl

import (
	"context"
	"math"
	"math/rand/v2"
	"slices"
	"testing"
	"time"
)

func TestLay(t *testing.T) {
	plate, l := block(vec{60, 40, 5}, 4, 12, 10), block(vec{60, 40, 5}, 0, 0, 0)
	l = append(l, moved(block(vec{9, 14, 25}, 0, 0, 0), func(p vec) vec { return vec{p[0], p[1], p[2] + 5} })...)
	square, cube := block(vec{80, 80, 4}, 2, 70, 62), block(vec{20, 20, 20}, 0, 0, 0)
	for _, c := range []struct {
		name     string
		print    *Solid
		part     Mesh
		min, max float64
		close    bool // but for the flat sides of round faces
	}{
		{"turned", turned(plate), plate, 0, 0.001, true},
		{"hole 1 mm wider", turned(block(vec{60, 40, 5}, 5, 12, 10)), plate, 0.4, 0.8, false},
		{"hole 1 mm away", turned(block(vec{60, 40, 5}, 4, 13, 10)), plate, 0.4, 1.1, false},
		{"no hole", turned(block(vec{60, 40, 5}, 0, 0, 0)), plate, 1.9, 2.9, false},
		{"spike added", turned(append(append(Mesh{}, plate...), tri{{40, 20, 5}, {42, 20, 5}, {40, 20, 15}}, tri{{42, 20, 5}, {40, 22, 5}, {40, 20, 15}}, tri{{40, 22, 5}, {40, 20, 5}, {40, 20, 15}}, tri{{40, 20, 5}, {40, 22, 5}, {42, 20, 5}})), plate, 9.99, 10.01, false},
		{"0.5 mm longer", turned(block(vec{60.5, 40, 5}, 4, 12, 10)), plate, 0.2, 0.6, false},
		{"without a mirror plane", turned(l), l, 0, 0.001, true},
		{"mirrored", turned(l).Mirrored(), l, 1, math.Inf(1), false},
		// Seen from four sides this looks almost the same, and a cube has no main axes at all.
		{"square plate with one small hole", turned(square), square, 0, 0.001, true},
		{"cube", turned(cube), cube, 0, 0.001, true},
		// A disc has to be turned until the pin fits. The rim of the coarse one is up to 0.27 mm off.
		{"disc", turned(disc(40, 0.05)), disc(90, 0), 0, tol, true},
		{"stray triangle without an area", New(append(append(Mesh{}, plate...), tri{{500, 0, 0}, {500, 0, 0}, {500, 0, 0}})), plate, 0, 0.001, true},
		{"coarse disc", turned(disc(27, 0.05)), disc(90, 0), 0.2, 0.3, true},
	} {
		f, err := Lay(context.Background(), c.print, New(c.part), tol)
		if err != nil || f.Max < c.min || f.Max > c.max || (f.Excess <= tol) != c.close {
			t.Errorf("%s: %+v, %v", c.name, f, err)
		}
	}
}

// spun turns a mesh any way. Parts without clear axes fit only when the right turn is among those tried.
func spun(m Mesh, seed uint64) *Solid {
	r := rand.New(rand.NewPCG(seed, 7))
	x, y := vec{r.NormFloat64(), r.NormFloat64(), r.NormFloat64()}, vec{r.NormFloat64(), r.NormFloat64(), r.NormFloat64()}
	x = scale(x, 1/norm(x))
	z := cross(x, y)
	z = scale(z, 1/norm(z))
	y = cross(z, x)
	return New(moved(m, func(p vec) vec { return add(scale(x, p[0]), add(scale(y, p[1]), scale(z, p[2]))) }))
}

func ball(n int, r float64) (m Mesh) {
	at := func(i, j int) vec {
		a, b := math.Pi*float64(i)/float64(n), math.Pi*float64(j%(2*n))/float64(n)
		return vec{r * math.Sin(a) * math.Cos(b), r * math.Sin(a) * math.Sin(b), r * math.Cos(a)}
	}
	for i := range n {
		for j := range 2 * n {
			p, q, s, t := at(i, j), at(i+1, j), at(i+1, j+1), at(i, j+1)
			if i > 0 {
				m = append(m, tri{p, s, t})
			}
			if i < n-1 {
				m = append(m, tri{p, q, s})
			}
		}
	}
	return m
}

func TestLayInAnyRotation(t *testing.T) {
	bolts := func(odd float64) Mesh { // a square plate with a hole in each corner, one of another size
		m := block(vec{80, 80, 4}, 0, 0, 0)
		for i, c := range [][2]float64{{8, 8}, {64, 8}, {8, 64}, {64, 64}} {
			size := 6.
			if i == 3 {
				size = odd
			}
			m = append(m, moved(block(vec{size, size, 3}, 0, 0, 0), func(p vec) vec { return vec{p[0] + c[0], p[1] + c[1], p[2] + 4} })...)
		}
		return m
	}
	post := func(m Mesh, size, x, y, z float64) Mesh {
		return append(m, moved(block(vec{size, size, size}, 0, 0, 0), func(p vec) vec { return add(p, vec{x, y, z}) })...)
	}
	posts := append(Mesh{}, disc(48, 0)[:4*48]...)
	for i := range 5 {
		sin, cos := math.Sincos(2 * math.Pi * float64(i) / 5)
		posts = append(posts, moved(disc(12, 0)[4*12:], func(p vec) vec { return add(p, vec{30*cos - 30, 30 * sin, 0}) })...)
	}
	for name, m := range map[string]Mesh{
		"cube":                       block(vec{20, 20, 20}, 0, 0, 0),
		"four posts":                 bolts(7),
		"disc with a pin":            disc(60, 0),
		"hexagon, which has no axes": disc(6, 0)[:4*6],
		"stepped hexagon":            append(append(Mesh{}, disc(6, 0)[:4*6]...), moved(disc(6, 0)[:4*6], func(p vec) vec { return vec{p[0] / 2, p[1] / 2, p[2] + 5} })...),
		"disc with five posts":       posts,
		"cube with two knobs": append(append(append(Mesh{}, block(vec{20, 20, 20}, 0, 0, 0)...),
			moved(block(vec{2, 2, 1}, 0, 0, 0), func(p vec) vec { return add(p, vec{9, 9, 20}) })...), moved(block(vec{4, 1, 1}, 0, 0, 0), func(p vec) vec { return add(p, vec{8, 9.5, -1}) })...),
		"cube with a knob":      post(block(vec{20, 20, 20}, 0, 0, 0), 2, 9, 9, 20),
		"ball with a post":      post(ball(12, 25), 2, 12, 0, 23),
		"ball with a tiny post": post(ball(40, 25), 1, 12, 0, 22.5),
	} {
		part := New(m)
		for seed := range uint64(6) {
			if f, _ := Lay(context.Background(), spun(m, seed), part, tol); f.Max > tol {
				t.Errorf("%s, turn %d: %+v", name, seed, f)
			}
		}
	}
}

// The flat sides of a coarse ball tell nothing about how it is turned. The post does.
func TestLayCoarse(t *testing.T) {
	with := func(n int) Mesh {
		return append(ball(n, 25), moved(block(vec{2, 2, 2}, 0, 0, 0), func(p vec) vec { return add(p, vec{12, 0, 23}) })...)
	}
	part := New(with(48))
	for seed := range uint64(8) {
		if f, _ := Lay(context.Background(), spun(with(24), seed), part, tol); f.Max > tol {
			t.Errorf("turn %d: %+v", seed, f)
		}
	}
}

func TestLayFindsHolesInSheets(t *testing.T) {
	size := vec{150, 100, 0.2}
	for name, c := range map[string]struct{ print, part Mesh }{
		"added": {block(size, 1.8, 61.3, 47.9), block(size, 0, 0, 0)}, // as wide as a round one of 2 mm on average
		"gone":  {block(size, 0, 0, 0), block(size, 1.8, 90.2, 13.1)},
		"moved": {block(size, 1.8, 70, 50), block(size, 1.8, 75, 50)},
	} {
		f, err := Lay(context.Background(), turned(c.print), New(c.part), tol)
		if err != nil || f.Max <= tol {
			t.Errorf("%s: %+v, %v", name, f, err)
		}
	}
	// Too large for enough points: the answer says what can be missed.
	huge := block(vec{3000, 2000, 5}, 0, 0, 0)
	if f, _ := Lay(context.Background(), New(huge), New(huge), tol); f.Max > 0.01 || f.Hidden < 3 || f.Hidden > 10 {
		t.Errorf("huge sheet: %+v", f)
	}
	if f, _ := Lay(context.Background(), New(block(size, 0, 0, 0)), New(block(size, 0, 0, 0)), tol); f.Hidden != 0 {
		t.Errorf("sheet: %+v", f)
	}
}

// Every circle of the size that the points have to hit holds one, on a slope and across triangles.
func TestGrid(t *testing.T) {
	const apart = 1.2
	r := rand.New(rand.NewPCG(5, 6))
	for range 40 {
		s := spun(block(vec{40, 30, 0.5}, 7, 20, 15), r.Uint64())
		var points []vec
		for _, x := range s.Mesh {
			x.grid(apart, func(p vec) bool {
				if norm(sub(x.closest(p), p)) > 1e-9 {
					t.Fatalf("%v is not on the triangle", p)
				}
				points = append(points, p)
				return true
			})
		}
		s.sample(200, func(p vec, i int) {
			inner := true // away from the edges of the sheet, where a circle would hang over
			n := scale(s.Mesh[i].cross(), 1/norm(s.Mesh[i].cross()))
			for _, x := range s.Mesh {
				if c := x.cross(); math.Abs(dot(c, n)) < 0.5*norm(c) && norm(sub(x.closest(p), p)) < 1 {
					inner = false
				}
			}
			if inner && !slices.ContainsFunc(points, func(q vec) bool { return norm(sub(p, q)) < apart/math.Sqrt2+1e-6 }) {
				t.Errorf("no point near %v", p)
			}
		})
	}
}

// The CAD kernel cannot turn every face of a STEP file into triangles.
func TestLayOverPartWithGap(t *testing.T) {
	m := block(vec{60, 40, 12}, 9, 14, 10)
	gap := New(append(append(Mesh{}, m[:2]...), m[4:]...)) // one wall of the hole is missing
	for name, c := range map[string]struct {
		print *Solid
		max   float64
	}{
		"same":            {turned(m), tol},
		"another in x, y": {turned(block(vec{60, 41, 12}, 9, 14, 10)), 1.1},
	} {
		f, err := Lay(context.Background(), c.print, gap, tol)
		if err != nil || !f.Gap || f.Max > c.max || f.Max < c.max-1 {
			t.Errorf("%s: %+v, %v", name, f, err)
		}
	}
	// Even a whole outer wall can be missing.
	round := append(append(Mesh{}, disc(60, 0)[:4*60]...), moved(disc(24, 0)[4*24:], func(p vec) vec { return p })...)
	var open Mesh
	for _, x := range round {
		if c := x.cross(); norm(x.middle()) < 39 || math.Abs(c[2]) > 0.5*norm(c) {
			open = append(open, x)
		}
	}
	part, whole := New(open), New(round)
	part.Volume, part.Area, part.Centroid, part.Moments, part.Axes = whole.Volume, whole.Area, whole.Centroid, whole.Moments, whole.Axes
	if f, _ := Lay(context.Background(), turned(round), part, tol); f.Max > tol || !f.Gap {
		t.Errorf("without the outer wall: %+v", f)
	}
	// The gap does not hide an edit at another place.
	post := append(append(Mesh{}, m...), moved(block(vec{3, 3, 1}, 0, 0, 0), func(p vec) vec { return vec{p[0] + 45, p[1] + 25, p[2] + 12} })...)
	if f, _ := Lay(context.Background(), turned(post), gap, tol); f.Max < 0.9 || !f.Gap {
		t.Errorf("post added: %+v", f)
	}
	if f, _ := Lay(context.Background(), turned(m), New(m), tol); f.Gap {
		t.Errorf("no gap: %+v", f)
	}
}

func TestLayStops(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	fine := disc(5_000, 0)
	print, part := New(fine), New(fine)
	print.faces()
	part.faces()
	start := time.Now()
	if _, err := Lay(ctx, print, part, tol); err == nil {
		t.Error("it finished")
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("it stopped after %v", d)
	}
}
