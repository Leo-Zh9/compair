package stl

import (
	"cmp"
	"math"
	"slices"
)

// tree finds the closest triangle: boxes in boxes, with one triangle in the smallest.
type tree struct {
	mesh  Mesh
	order []int32
	nodes []node
}

type node struct {
	lo, hi     vec
	start, end int32 // triangles in order, when left is 0
	left       int32 // the other half follows it
}

func (s *Solid) faces() *tree {
	s.once.Do(func() {
		s.tree = newTree(s.Mesh)
		s.findGaps()
	})
	return s.tree
}

func newTree(m Mesh) *tree {
	t := &tree{mesh: m, order: make([]int32, len(m)), nodes: make([]node, 1, len(m)+1)}
	mid := make([]vec, len(m))
	for i, x := range m {
		t.order[i] = int32(i)
		mid[i] = add(x[0], add(x[1], x[2]))
	}
	var build func(n, start, end int32)
	build = func(n, start, end int32) {
		nd := node{lo: vec{math.Inf(1), math.Inf(1), math.Inf(1)}, hi: vec{math.Inf(-1), math.Inf(-1), math.Inf(-1)}, start: start, end: end}
		for _, i := range t.order[start:end] {
			for _, p := range m[i] {
				for k := range p {
					nd.lo[k], nd.hi[k] = min(nd.lo[k], p[k]), max(nd.hi[k], p[k])
				}
			}
		}
		if end-start > 1 {
			k, d := 0, sub(nd.hi, nd.lo)
			for i := range d {
				if d[i] > d[k] {
					k = i
				}
			}
			slices.SortFunc(t.order[start:end], func(a, b int32) int {
				return cmp.Or(cmp.Compare(mid[a][k], mid[b][k]), cmp.Compare(a, b))
			})
			nd.left = int32(len(t.nodes))
			t.nodes = append(t.nodes, node{}, node{})
			half := (start + end) / 2
			build(nd.left, start, half)
			build(nd.left+1, half, end)
		}
		t.nodes[n] = nd
	}
	build(0, 0, int32(len(m)))
	return t
}

func (n *node) away(p vec) (d float64) {
	for k := range p {
		x := max(n.lo[k]-p[k], 0, p[k]-n.hi[k])
		d += x * x
	}
	return d
}

// nearest returns the distance to the closest triangle, its number and the point on it. Beyond limit
// it returns limit.
func (t *tree) nearest(p vec, limit float64) (float64, int, vec) {
	best, hit, at := limit*limit, 0, p
	type entry struct {
		node int32
		away float64
	}
	var stack [64]entry
	n := 1
	for n > 0 {
		n--
		if stack[n].away >= best {
			continue
		}
		nd := &t.nodes[stack[n].node]
		if nd.left == 0 {
			for _, i := range t.order[nd.start:nd.end] {
				q := t.mesh[i].closest(p)
				d := sub(p, q)
				if e := dot(d, d); e < best {
					best, hit, at = e, int(i), q
				}
			}
			continue
		}
		a := entry{nd.left, t.nodes[nd.left].away(p)}
		b := entry{nd.left + 1, t.nodes[nd.left+1].away(p)}
		if a.away < b.away {
			a, b = b, a
		}
		for _, e := range [2]entry{a, b} { // the closer one is next
			if e.away < best {
				stack[n] = e
				n++
			}
		}
	}
	return math.Sqrt(best), hit, at
}

// closest is the point of the triangle that is closest to p.
func (t tri) closest(p vec) vec {
	ab, ac, ap := sub(t[1], t[0]), sub(t[2], t[0]), sub(p, t[0])
	d1, d2 := dot(ab, ap), dot(ac, ap)
	if d1 <= 0 && d2 <= 0 {
		return t[0]
	}
	bp := sub(p, t[1])
	d3, d4 := dot(ab, bp), dot(ac, bp)
	if d3 >= 0 && d4 <= d3 {
		return t[1]
	}
	vc := d1*d4 - d3*d2
	if vc <= 0 && d1 >= 0 && d3 <= 0 {
		return add(t[0], scale(ab, d1/(d1-d3)))
	}
	cp := sub(p, t[2])
	d5, d6 := dot(ab, cp), dot(ac, cp)
	if d6 >= 0 && d5 <= d6 {
		return t[2]
	}
	vb := d5*d2 - d1*d6
	if vb <= 0 && d2 >= 0 && d6 <= 0 {
		return add(t[0], scale(ac, d2/(d2-d6)))
	}
	va := d3*d6 - d5*d4
	if va <= 0 && d4-d3 >= 0 && d5-d6 >= 0 {
		return add(t[1], scale(sub(t[2], t[1]), (d4-d3)/((d4-d3)+(d5-d6))))
	}
	den := 1 / (va + vb + vc)
	return add(t[0], add(scale(ab, vb*den), scale(ac, vc*den)))
}
