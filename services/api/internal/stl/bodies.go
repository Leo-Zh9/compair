package stl

import "math"

// Bodies counts the separate pieces of a mesh. Pieces that share a corner are one, and the wall of a
// cavity inside a piece, which faces inwards, is none of its own.
func (s *Solid) Bodies() int {
	ids := map[[3]float64]int{} // corners, some of which programs write with a different last digit
	var root []int
	find := func(i int) int {
		for root[i] != i {
			root[i] = root[root[i]]
			i = root[i]
		}
		return i
	}
	first := make([]int, len(s.Mesh))
	for i, t := range s.Mesh {
		for k, p := range t {
			for c := range p {
				p[c] = math.Round(p[c]*1000) + 0 // -0 becomes 0
			}
			id, ok := ids[p]
			if !ok {
				id = len(root)
				ids[p] = id
				root = append(root, id)
			}
			if k == 0 {
				first[i] = id
			}
			root[find(id)] = find(first[i])
		}
	}
	volume := map[int]float64{}
	for i, t := range s.Mesh {
		volume[find(first[i])] += dot(sub(t[0], s.Centroid), cross(sub(t[1], s.Centroid), sub(t[2], s.Centroid)))
	}
	n := 0
	for _, v := range volume {
		if v > 0 {
			n++
		}
	}
	return n
}
