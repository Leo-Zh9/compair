package stl

import (
	"cmp"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"slices"
	"sync"
)

type vec = [3]float64

// Mesh is a list of triangles in mm.
type Mesh []tri

// Solid is a mesh with its measures. Two solids of the same shape have the same volume, area and
// moments, whichever way they are turned.
type Solid struct {
	Mesh         Mesh
	Volume, Area float64
	Centroid     vec
	Moments      vec    // principal moments of inertia at density 1, smallest first
	Axes         [3]vec // of the moments, right-handed
	Closed       bool   // the surface has no gaps, so that the measures above mean something

	bulge []float64 // per triangle: how far the round face that it stands for may be from it
	open  []tri     // edges with a triangle on one side only, as triangles without an area
	once  sync.Once // for what only a comparison needs
	tree  *tree
	gaps  [][2]vec // the box around each gap
}

// maxOpen is how many open edges are looked at one by one. With more, a gap can be anywhere.
const maxOpen = 1000

// ReadGLB reads the triangles of a part that the geometry worker wrote. A part without a surface gives nil.
func ReadGLB(path string) (*Solid, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	damaged := fmt.Errorf("%s is damaged", path)
	if len(b) < 28 {
		return nil, damaged
	}
	head := 20 + int(binary.LittleEndian.Uint32(b[12:]))
	var doc struct {
		BufferViews []struct{ ByteOffset, ByteLength int }
	}
	if len(b) < head+8 || json.Unmarshal(b[20:head], &doc) != nil || len(doc.BufferViews) != 3 {
		return nil, damaged
	}
	b = b[head+8:]
	points, corners := doc.BufferViews[0], doc.BufferViews[2]
	if len(b) < corners.ByteOffset+corners.ByteLength {
		return nil, damaged
	}
	if corners.ByteLength == 0 {
		return nil, nil
	}
	m := make(Mesh, corners.ByteLength/12)
	for i := range m {
		for k := range m[i] {
			at := points.ByteOffset + 12*int(binary.LittleEndian.Uint32(b[corners.ByteOffset+12*i+4*k:]))
			if at+12 > len(b) {
				return nil, damaged
			}
			for c := range m[i][k] {
				m[i][k][c] = float64(math.Float32frombits(binary.LittleEndian.Uint32(b[at+4*c:])))
			}
		}
	}
	if s := New(m); s.Area > 0 {
		return s, nil
	}
	return nil, nil
}

func add(a, b vec) vec           { return vec{a[0] + b[0], a[1] + b[1], a[2] + b[2]} }
func sub(a, b vec) vec           { return vec{a[0] - b[0], a[1] - b[1], a[2] - b[2]} }
func scale(a vec, k float64) vec { return vec{a[0] * k, a[1] * k, a[2] * k} }
func dot(a, b vec) float64       { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }
func norm(a vec) float64         { return math.Sqrt(dot(a, a)) }
func cross(a, b vec) vec {
	return vec{a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]}
}

// cross points out of the solid and is twice as long as the area.
func (t tri) cross() vec  { return cross(sub(t[1], t[0]), sub(t[2], t[0])) }
func (t tri) empty() bool { return norm(t.cross()) == 0 }
func (t tri) middle() vec { return scale(add(t[0], add(t[1], t[2])), 1./3) }

func New(m Mesh) *Solid {
	s := &Solid{Mesh: m}
	var second [3][3]float64
	origin := m[0][0] // close to the part, for the sake of precision
	for _, t := range m {
		s.Area += norm(t.cross()) / 2
		a, b, c := sub(t[0], origin), sub(t[1], origin), sub(t[2], origin)
		v := dot(a, cross(b, c)) / 6
		s.Volume += v
		sum := add(a, add(b, c))
		s.Centroid = add(s.Centroid, scale(sum, v/4))
		for i := range second {
			for j := range second {
				second[i][j] += v / 20 * (a[i]*a[j] + b[i]*b[j] + c[i]*c[j] + sum[i]*sum[j])
			}
		}
	}
	if s.Volume < 0 { // written inside out
		return New(m.flipped(1))
	}
	if s.Volume > 0 {
		s.Centroid = scale(s.Centroid, 1/s.Volume)
	}
	for i := range second {
		for j := range second {
			second[i][j] -= s.Volume * s.Centroid[i] * s.Centroid[j]
		}
	}
	trace := second[0][0] + second[1][1] + second[2][2]
	about := func(a vec) float64 {
		return trace - dot(a, vec{dot(second[0], a), dot(second[1], a), dot(second[2], a)})
	}
	s.Axes = eigenvectors(second)
	slices.SortFunc(s.Axes[:], func(a, b vec) int { return cmp.Compare(about(a), about(b)) })
	if dot(s.Axes[0], cross(s.Axes[1], s.Axes[2])) < 0 {
		s.Axes[2] = scale(s.Axes[2], -1)
	}
	s.Moments = vec{about(s.Axes[0]), about(s.Axes[1]), about(s.Axes[2])}
	s.Centroid = add(s.Centroid, origin)
	if !s.edges(0) { // some programs write the same corner with a different last digit
		s.edges(1e-3)
	}
	// Triangles without an area only fill gaps between edges. Their corners can be anywhere.
	if slices.ContainsFunc(m, tri.empty) {
		all := s.bulge
		s.Mesh, s.bulge = nil, nil
		for i, t := range m {
			if !t.empty() {
				s.Mesh, s.bulge = append(s.Mesh, t), append(s.bulge, all[i])
			}
		}
	}
	return s
}

// Mirrored is the other-handed shape.
func (s *Solid) Mirrored() *Solid { return New(s.Mesh.flipped(-1)) }

// flipped turns the triangles over and multiplies x by k.
func (m Mesh) flipped(k float64) Mesh {
	out := make(Mesh, len(m))
	for i, t := range m {
		for j := range t {
			t[j][0] *= k
		}
		out[i] = tri{t[0], t[2], t[1]}
	}
	return out
}

// edges looks at the triangles on both sides of every edge, to find gaps and round faces. Corners are
// one point when they are equal as 32-bit numbers, after rounding to grid when that is not 0.
func (s *Solid) edges(grid float64) bool {
	type edge struct {
		a, b, t int32
		side    int8 // of the triangle, from this corner to the next
		back    bool // that is from b to a
	}
	ids := map[[3]float32]int32{}
	es := make([]edge, 0, 3*len(s.Mesh))
	for i, t := range s.Mesh {
		var id [3]int32
		for k, p := range t {
			var key [3]float32
			for c := range p {
				if grid > 0 {
					p[c] = math.Round(p[c]/grid) * grid
				}
				key[c] = float32(p[c])
			}
			n, ok := ids[key]
			if !ok {
				n = int32(len(ids))
				ids[key] = n
			}
			id[k] = n
		}
		for k, a := range id {
			if b := id[(k+1)%3]; a != b {
				es = append(es, edge{min(a, b), max(a, b), int32(i), int8(k), a > b})
			}
		}
	}
	slices.SortFunc(es, func(x, y edge) int {
		return cmp.Or(cmp.Compare(x.a, y.a), cmp.Compare(x.b, y.b), cmp.Compare(x.t, y.t))
	})
	s.Closed = true
	s.bulge, s.open = make([]float64, len(s.Mesh)), nil
	var pairs [][2]int32
	for i, j := 0, 0; i < len(es); i = j {
		forth := 0
		for j = i; j < len(es) && es[j].a == es[i].a && es[j].b == es[i].b; j++ {
			forth++
			if es[j].back {
				forth -= 2
			}
		}
		if forth != 0 {
			s.Closed = false
			if t, k := s.Mesh[es[i].t], es[i].side; len(s.open) <= maxOpen {
				s.open = append(s.open, tri{t[k], t[(k+1)%3], t[k]})
			}
		}
		if j-i != 2 {
			continue
		}
		t, u := s.Mesh[es[i].t], s.Mesh[es[i+1].t]
		pairs = append(pairs, [2]int32{es[i].t, es[i+1].t})
		turn := math.Atan2(norm(cross(t.cross(), u.cross())), dot(t.cross(), u.cross()))
		if turn < 0.01 || turn > 0.8 { // flat, or a real corner: 8 sides are no longer round
			continue
		}
		length := norm(sub(t[es[i].side], t[(es[i].side+1)%3]))
		for _, e := range es[i:j] {
			chord := norm(s.Mesh[e.t].cross()) / length
			s.bulge[e.t] = max(s.bulge[e.t], chord/2*math.Tan(turn/4))
		}
	}
	own := slices.Clone(s.bulge)
	for _, p := range pairs { // a flat face ends where the round one next to it does
		s.bulge[p[0]], s.bulge[p[1]] = max(s.bulge[p[0]], own[p[1]]), max(s.bulge[p[1]], own[p[0]])
	}
	return s.Closed
}

// Like says whether two solids are so close in size that laying one over the other is worth it. A
// coarse mesh of a round part has up to 5 % less volume.
func (s *Solid) Like(o *Solid) bool { return s.Unlike(o) < 1 }

// Unlike says how far the measures of two solids are apart. From 1 on they are different parts.
func (s *Solid) Unlike(o *Solid) float64 {
	far := max(math.Abs(s.Volume-o.Volume)/(0.08*o.Volume), math.Abs(s.Area-o.Area)/(0.08*o.Area))
	for i := range s.Moments {
		far = max(far, math.Abs(s.Moments[i]-o.Moments[i])/(0.12*o.Moments[2]))
	}
	return far
}

// findGaps puts a box around the open edges that meet each other.
func (s *Solid) findGaps() {
	around := func(box [2]vec, points ...vec) [2]vec {
		for _, p := range points {
			for i := range p {
				box[0][i], box[1][i] = min(box[0][i], p[i]), max(box[1][i], p[i])
			}
		}
		return box
	}
	if len(s.open) > maxOpen {
		box := [2]vec{s.Mesh[0][0], s.Mesh[0][0]}
		for _, t := range s.Mesh {
			box = around(box, t[:]...)
		}
		s.gaps, s.open = [][2]vec{box}, nil
	}
	for _, e := range s.open {
		box := around([2]vec{e[0], e[0]}, e[1])
		for n := -1; n != len(s.gaps); { // until nothing touches it
			n = len(s.gaps)
			s.gaps = slices.DeleteFunc(s.gaps, func(o [2]vec) bool {
				for i := range box[0] {
					if o[0][i] > box[1][i]+1e-3 || box[0][i] > o[1][i]+1e-3 {
						return false
					}
				}
				box = around(box, o[:]...)
				return true
			})
		}
		s.gaps = append(s.gaps, box)
	}
}

// inGap says whether p can be on a face that is missing: it is in the box around the gap, or on, the
// point of the surface that is closest to it, is at the edge of one.
func (s *Solid) inGap(p, on vec, tol float64) bool {
	return s.atRim(on) || slices.ContainsFunc(s.gaps, func(box [2]vec) bool {
		for i := range p {
			if p[i] < box[0][i]-tol || p[i] > box[1][i]+tol {
				return false
			}
		}
		return true
	})
}

func (s *Solid) atRim(on vec) bool {
	return slices.ContainsFunc(s.open, func(e tri) bool { return norm(sub(e.closest(on), on)) < 0.01 })
}
