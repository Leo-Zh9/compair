package stl

import (
	"cmp"
	"context"
	"math"
	"math/rand/v2"
	"slices"
)

// Fit says how well one shape lies on another when it is turned and moved, never mirrored. Lengths are in mm.
type Fit struct {
	Max    float64 // the largest distance found from one surface to the other
	Excess float64 // the same, less what the flat triangles of round faces in the print explain
	Share  float64 // how much of the surface has at most the tolerance as Excess
	Gap    bool    // part has a gap where print has a surface, which is left out of the above
	Hidden float64 // when it is more than Hole, a hole this wide in a thin sheet can be missed; else 0
}

type pose struct {
	r [3]vec // rows
	t vec
}

func (m pose) apply(p vec) vec {
	return vec{dot(m.r[0], p) + m.t[0], dot(m.r[1], p) + m.t[1], dot(m.r[2], p) + m.t[2]}
}

func (m pose) back(p vec) vec {
	p = sub(p, m.t)
	return add(scale(m.r[0], p[0]), add(scale(m.r[1], p[1]), scale(m.r[2], p[2])))
}

// Lay turns print until it lies on part as well as it can and measures what is left between them, in
// both directions. The points are the corners and the middles of the sides of all triangles, and points
// that fill the triangles between them. A larger Max than the tolerance is the largest distance seen,
// and there may be a larger one. It is infinite for shapes that have little in common. The error is the
// one of the context.
func Lay(ctx context.Context, print, part *Solid, tol float64) (Fit, error) {
	type way struct {
		pose
		score float64
	}
	byScore := func(a, b way) int { return cmp.Compare(a.score, b.score) }
	few, some, faces := print.spread(150), print.spread(250), part.faces()
	var starts, ways []way
	for _, m := range poses(print, part) {
		if ctx.Err() != nil {
			return Fit{}, ctx.Err()
		}
		w := way{pose: m}
		for _, p := range few {
			d, _, _ := faces.nearest(m.apply(p.at), math.Cbrt(part.Volume)/5)
			w.score += max(0, d-p.bulge)
		}
		starts = append(starts, w)
	}
	slices.SortStableFunc(starts, byScore)
	apart := func(list []way, w way, degrees float64) bool {
		return !slices.ContainsFunc(list, func(o way) bool {
			return dot(o.r[0], w.r[0])+dot(o.r[1], w.r[1])+dot(o.r[2], w.r[2]) > 1+2*math.Cos(degrees*math.Pi/180)
		})
	}
	var tried []way
	for _, w := range starts {
		if len(tried) == 24 || ctx.Err() != nil {
			break
		}
		if !apart(tried, w, 3) {
			continue
		}
		tried = append(tried, w)
		for range 3 {
			w.score, _ = w.refine(few, part, 10)
		}
		if apart(ways, w, 3) {
			ways = append(ways, w)
		}
	}
	slices.SortStableFunc(ways, byScore)
	var spots []spot
	best := &comparison{Fit: Fit{Max: math.Inf(1), Excess: math.Inf(1)}, miss: math.Inf(1)}
	// A plate with one small hole nearly fits in four ways, so the best way shows only when all is measured.
	for _, w := range ways[:min(len(ways), 12)] {
		if w.score > 4*ways[0].score+tol {
			break
		}
		for step, moved := 0, 1.0; step < 20 && moved > 1e-3 && ctx.Err() == nil; step++ {
			if w.score, moved = w.refine(some, part, 9); step > 5 && w.score > 5*tol {
				break
			}
		}
		if w.score > tol { // most of the surface is elsewhere
			continue
		}
		c := &comparison{ctx: ctx, print: print, part: part, at: w.pose, tol: tol}
		c.spread(best.miss)
		if c.recheck(spots); c.Excess <= 2*tol {
			c.corners()
		}
		if c.Excess <= 2*tol {
			c.fill()
		}
		if ctx.Err() != nil {
			return Fit{}, ctx.Err()
		}
		spots = append(spots, c.worst)
		if c.Max <= tol || c.miss < best.miss {
			c.Excess = min(c.Excess, best.Excess)
			best = c
		}
		if best.Max <= tol {
			break
		}
	}
	if !best.whole && best.Share >= 0.9 {
		best.corners() // for the largest distance
	}
	return best.Fit, ctx.Err()
}

// spot is a point on triangle i of the print or the part.
type spot struct {
	from *Solid
	p    vec
	i    int
}

// comparison measures the distance between a print and a part in one position.
type comparison struct {
	Fit
	ctx         context.Context
	print, part *Solid
	at          pose
	tol         float64
	miss        float64 // mean square of the excess, to choose between two positions
	whole       bool    // all corners were measured
	worst       spot    // where Max is

	// A point cannot be further away than the last one and the way between them.
	last  vec
	lastD float64
}

func (c *comparison) reach(p vec) float64 { return c.lastD + norm(sub(p, c.last)) + 1e-9 }

// sides calls f for the print, whose points are compared with the part, and then the other way round.
func (c *comparison) sides(f func(from *Solid, look func(p vec, i int) float64)) {
	for _, s := range []struct {
		from, to *Solid
		move     func(vec) vec
	}{{c.print, c.part, c.at.apply}, {c.part, c.print, c.at.back}} {
		c.lastD = math.Inf(1)
		f(s.from, func(p vec, i int) float64 { // p is on triangle i of from
			at, own := s.move(p), i
			d, hit, on := s.to.faces().nearest(at, c.reach(p))
			c.last, c.lastD = p, d
			if s.from == c.part {
				i = hit
			} else if d > c.tol && c.part.inGap(at, on, c.tol) {
				c.Gap = true
				return 0
			}
			left := max(0, d-c.print.bulge[i])
			if d > c.Max {
				c.Max, c.worst = d, spot{s.from, p, own}
			}
			c.Excess = max(c.Excess, left)
			return left
		})
	}
}

// spread measures points all over, until they miss more than another position did.
func (c *comparison) spread(miss float64) {
	const points = 2000 // per side
	c.sides(func(from *Solid, look func(vec, int) float64) {
		n := min(len(from.Mesh), points)
		for k := range n { // small shapes have many triangles for their area
			i := k * len(from.Mesh) / n
			left := look(from.Mesh[i].middle(), i)
			c.miss += left * left * points / float64(n)
		}
		from.sample(points, func(p vec, i int) {
			if c.miss <= miss {
				left := look(p, i)
				c.miss += left * left
				if left <= c.tol {
					c.Share += 1. / (2 * points)
				}
			}
		})
	})
}

// recheck measures where others were off the most. A small edit is off in every position, and this
// finds it without all other points.
func (c *comparison) recheck(spots []spot) {
	c.sides(func(from *Solid, look func(vec, int) float64) {
		for _, s := range spots {
			if s.from == from {
				look(s.p, s.i)
			}
		}
	})
}

func (c *comparison) corners() {
	c.whole = true
	c.sides(func(from *Solid, look func(vec, int) float64) {
		for i, t := range from.Mesh {
			if i%256 == 0 && c.ctx.Err() != nil {
				return
			}
			for k, p := range t {
				for _, p := range []vec{p, scale(add(p, t[(k+1)%3]), 0.5)} {
					if c.reach(p) > c.tol {
						look(p, i)
					}
				}
			}
		}
	})
}

// The points that fill the triangles are close enough to hit every hole of this width in mm, unless
// the surface needs more than so many of them. Neither depends on the speed of the machine.
const (
	Hole       = 2.0
	fillPoints = 2_000_000
)

// fill measures points between the corners. All corners of a hole in a thin sheet are close to the
// sheet without the hole. The middle of the hole is not.
func (c *comparison) fill() {
	apart := math.Sqrt2 * (Hole/2 - c.tol) // then no circle of the points that are too far away is empty
	if least := math.Sqrt(2 * max(c.print.Area, c.part.Area) / fillPoints); least > apart {
		apart = least
		c.Hidden = apart*math.Sqrt2 + 2*c.tol
	}
	c.sides(func(from *Solid, look func(vec, int) float64) {
		n := 0
		for i, t := range from.Mesh {
			t.grid(apart, func(p vec) bool {
				look(p, i)
				n++
				return n%256 != 0 || c.ctx.Err() == nil
			})
		}
	})
}

// grid calls f for the points of a square grid that lie on the triangle, at most apart from each other,
// until f returns false. The grid is the same for all triangles that look to about the same side, so it goes on from one to
// the next. It is laid on the plane of two axes that the triangle is closest to.
func (t tri) grid(apart float64, f func(vec) bool) {
	n := t.cross()
	k := 0 // the axis that the triangle looks to most
	for i := range n {
		if math.Abs(n[i]) > 1.001*math.Abs(n[k]) {
			k = i
		}
	}
	steep := math.Abs(n[k]) / norm(n)
	for _, level := range []float64{0.95, 0.8, 0.57} {
		if steep >= level {
			apart *= level
			break
		}
	}
	x, y := (k+1)%3, (k+2)%3
	low, high := min(t[0][y], t[1][y], t[2][y]), max(t[0][y], t[1][y], t[2][y])
	for row := math.Ceil(low / apart); row*apart <= high; row++ {
		v := row * apart
		from, to := math.Inf(1), math.Inf(-1)
		for i, a := range t { // where the row crosses the sides
			b := t[(i+1)%3]
			if (a[y] <= v) != (b[y] <= v) {
				u := a[x] + (v-a[y])/(b[y]-a[y])*(b[x]-a[x])
				from, to = min(from, u), max(to, u)
			}
		}
		for col := math.Ceil(from / apart); col*apart <= to; col++ {
			var p vec
			p[x], p[y] = col*apart, v
			p[k] = t[0][k] - (n[x]*(p[x]-t[0][x])+n[y]*(p[y]-t[0][y]))/n[k]
			if !f(p) {
				return
			}
		}
	}
}

type point struct {
	at    vec
	bulge float64 // of its triangle
}

// spread returns n points by area, as many centres of triangles, which are dense at small shapes, and
// the furthest corners, which hold a ball with a small post in place.
func (s *Solid) spread(n int) (out []point) {
	for _, p := range s.far(12) {
		out = append(out, point{p, 0})
	}
	s.sample(n, func(p vec, i int) { out = append(out, point{p, s.bulge[i]}) })
	for k := range min(n, len(s.Mesh)) {
		i := k * len(s.Mesh) / min(n, len(s.Mesh))
		out = append(out, point{s.Mesh[i].middle(), s.bulge[i]})
	}
	return out
}

// sample calls f for n points spread over the surface by area. They are the same in every run.
func (s *Solid) sample(n int, f func(vec, int)) {
	rng := rand.New(rand.NewPCG(1, uint64(n)))
	next, done := s.Area/float64(n)*rng.Float64(), 0.0
	for i, t := range s.Mesh {
		done += norm(t.cross()) / 2
		for ; next < done; next += s.Area / float64(n) {
			u, v := rng.Float64(), rng.Float64()
			if u+v > 1 {
				u, v = 1-u, 1-v
			}
			f(add(t[0], add(scale(sub(t[1], t[0]), u), scale(sub(t[2], t[0]), v))), i)
		}
	}
}

// near says whether two moments are so close that their axes mean little.
func (s *Solid) near(i, j int) bool {
	return math.Abs(s.Moments[i]-s.Moments[j]) < 0.05*s.Moments[2]
}

func (s *Solid) round() bool { return s.near(0, 1) || s.near(1, 2) }

// poses lists the ways to turn a so that it may lie on b. Two solids with the same main axes fit in four
// ways. When two moments are nearly the same, their axes mean nothing, and a is turned about the third
// one in steps. When all three are, as for a cube or a ball, it is turned about the direction of its
// furthest corner.
func poses(a, b *Solid) (out []pose) {
	turn := func(from, to [3]vec) { // both right-handed
		var m pose
		for i := range m.r {
			for j := range m.r {
				m.r[i][j] = to[0][i]*from[0][j] + to[1][i]*from[1][j] + to[2][i]*from[2][j]
			}
		}
		m.t = sub(b.Centroid, m.apply(a.Centroid))
		out = append(out, m)
	}
	around := func(from [3]vec, x, y vec) { // turns from[0] to x and tries all places for the others
		const steps = 72
		z := cross(x, y)
		for step := range steps {
			sin, cos := math.Sincos(float64(step) * 2 * math.Pi / steps)
			v := add(scale(y, cos), scale(z, sin))
			turn(from, [3]vec{x, v, cross(x, v)})
		}
	}
	for _, f := range [][2]float64{{1, 1}, {1, -1}, {-1, 1}, {-1, -1}} {
		x, y := scale(b.Axes[0], f[0]), scale(b.Axes[1], f[1])
		turn(a.Axes, [3]vec{x, y, cross(x, y)})
	}
	near := func(i, j int) bool { return math.Abs(b.Moments[i]-b.Moments[j]) < 0.05*b.Moments[2] }
	switch {
	case near(0, 2):
		from := frame(sub(a.far(1)[0], a.Centroid))
		to := frame(sub(b.far(1)[0], b.Centroid))
		around(from, to[0], to[1])
	case near(0, 1), near(1, 2):
		k := 0
		if near(0, 1) {
			k = 2
		}
		from := [3]vec{a.Axes[k], a.Axes[(k+1)%3], a.Axes[(k+2)%3]}
		around(from, b.Axes[k], b.Axes[(k+1)%3])
		around(from, scale(b.Axes[k], -1), b.Axes[(k+1)%3])
	}
	return out
}

// frame is right-handed and starts with the direction x.
func frame(x vec) [3]vec {
	x = scale(x, 1/norm(x))
	y := cross(x, vec{1, 0, 0})
	if math.Abs(x[0]) > 0.8 {
		y = cross(x, vec{0, 1, 0})
	}
	y = scale(y, 1/norm(y))
	return [3]vec{x, y, cross(x, y)}
}

// far lists the corners that are furthest from the centre, at most n of them, seen from the centre at
// least 3 degrees apart.
func (s *Solid) far(n int) (out []vec) {
	longest := 0.0
	for len(out) < n {
		best, far := vec{}, 0.98*longest // others are not as far
		for _, t := range s.Mesh {
			for _, p := range t {
				d := sub(p, s.Centroid)
				if l := norm(d); l > far*(1+1e-6) && !slices.ContainsFunc(out, func(o vec) bool {
					o = sub(o, s.Centroid)
					return dot(o, d) > 0.9986*l*norm(o)
				}) {
					best, far = p, l
				}
			}
		}
		if far == 0.98*longest {
			break
		}
		longest = max(longest, far)
		out = append(out, best)
	}
	return out
}

// refine moves the points a little closer to the surface: one least-squares step along the directions to
// it. Of ten points the count closest ones matter. It returns how far they were away on average and how
// far they moved at most.
func (m *pose) refine(points []point, to *Solid, count int) (off, moved float64) {
	type hit struct {
		p, n vec // n is the direction from the surface
		d    float64
	}
	hits := make([]hit, 0, len(points))
	for _, x := range points {
		p := m.apply(x.at)
		d, t, q := to.faces().nearest(p, math.Inf(1))
		if to.atRim(q) { // it may lie on a face that is missing
			continue
		}
		h := hit{p, sub(p, q), max(0, d-x.bulge)}
		if d < 1e-9 {
			h.n = to.Mesh[t].cross()
		}
		h.n = scale(h.n, 1/max(norm(h.n), 1e-300))
		hits = append(hits, h)
	}
	slices.SortStableFunc(hits, func(a, b hit) int { return cmp.Compare(a.d, b.d) })
	hits = hits[:len(hits)*count/10]
	var centre vec
	for _, h := range hits {
		off += h.d / float64(len(hits))
		centre = add(centre, scale(h.p, 1/float64(len(hits))))
	}
	var a [6][7]float64 // for a small turn and a shift
	for _, h := range hits {
		w := cross(sub(h.p, centre), h.n)
		row := [7]float64{w[0], w[1], w[2], h.n[0], h.n[1], h.n[2], -h.d}
		for r := range a {
			for c := range row {
				a[r][c] += row[r] * row[c]
			}
		}
	}
	for i := range a { // a round part can turn freely: keep such turns small
		a[i][i] = a[i][i]*1.001 + 1e-6
	}
	var x [6]float64
	for i := range a { // no pivot needed: the matrix is positive definite
		for r := range a {
			if r != i {
				f := a[r][i] / a[i][i]
				for c := i; c < 7; c++ {
					a[r][c] -= f * a[i][c]
				}
			}
		}
	}
	for i := range x {
		x[i] = a[i][6] / a[i][i]
	}
	axis, shift := vec{x[0], x[1], x[2]}, vec{x[3], x[4], x[5]}
	angle := norm(axis)
	axis = scale(axis, 1/max(angle, 1e-300))
	sin, cos := math.Sincos(min(angle, 0.5))
	turn := func(v vec) vec {
		return add(scale(v, cos), add(scale(cross(axis, v), sin), scale(axis, dot(axis, v)*(1-cos))))
	}
	next := func(p vec) vec { return add(add(turn(sub(p, centre)), centre), shift) }
	for _, h := range hits {
		moved = max(moved, norm(sub(next(h.p), h.p)))
	}
	m.t = next(m.t)
	for c := range 3 {
		v := turn(vec{m.r[0][c], m.r[1][c], m.r[2][c]})
		m.r[0][c], m.r[1][c], m.r[2][c] = v[0], v[1], v[2]
	}
	return off, moved
}
