package match

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"sort"
	"strings"

	"github.com/Leo-Zh9/compair/services/api/internal/graph"
)

// Equal parts are told apart by where they are. How they are turned only decides between
// places that are equally near: 1 rad counts like this many mm. A bearing turns on its shaft
// all the time, but two bearings do not change places.
const radToMM = 0.01

// Placements closer than this are treated as the same placement.
const (
	SameTranslationMM = 1e-3
	SameRotationRad   = 1e-6
)

// A pairing that fits better by less than this only differs by rounding. Of a symmetric group,
// the first one stays then.
const clearlyBetter = 0.01

func placementCost(a, b graph.Mat) float64 {
	return graph.TranslationDistance(a, b) + radToMM*graph.RotationAngle(a, b)
}

// centres gives the centre of mass of every definition, as a shift from its origin. The origin
// can be far from the part, and a turn swings it a long way.
func centres(a *graph.Assembly) map[string]graph.Mat {
	out, weight := map[string]graph.Mat{}, map[string]float64{}
	var visit func(k string)
	visit = func(k string) {
		if _, ok := out[k]; ok {
			return
		}
		c, w := graph.Identity, 0.0
		add := func(p [3]float64, more float64) {
			w += more
			for i := range p {
				c[4*i+3] += (p[i] - c[4*i+3]) * more / w
			}
		}
		if p := a.Defs[k].Props; p != nil {
			add(p.Centroid, math.Abs(p.Volume)+1e-9) // sheets count when there is nothing else
		}
		for _, e := range a.Children[k] {
			if visit(e.Child); weight[e.Child] > 0 {
				add(e.Transform.Mul(out[e.Child]).Translation(), weight[e.Child])
			}
		}
		out[k], weight[k] = c, w
	}
	for _, k := range a.DefKeys() {
		visit(k)
	}
	return out
}

// worlds gives the places of every definition in the model.
func worlds(a *graph.Assembly) map[string][]graph.Mat {
	out := map[string][]graph.Mat{a.Root: {graph.Identity}}
	occ, err := a.Occurrences(occurrenceLimit)
	if err != nil {
		return nil // the places in the parent still count
	}
	for _, o := range occ {
		out[o.Def] = append(out[o.Def], o.World)
	}
	return out
}

// newFrame leads from the old axes of a sub-assembly to the new ones, if what is in it stayed
// where it was in the model. Every place has to give the same turn. The shift can differ, when the
// whole model moved.
func newFrame(b, h []graph.Mat) graph.Mat {
	if len(b) == 0 || len(b) != len(h) {
		return graph.Identity
	}
	frame := h[0].RigidInverse().Mul(b[0])
	for i := range b {
		if graph.RotationAngle(h[i].RigidInverse().Mul(b[i]), frame) > SameRotationRad {
			return graph.Identity
		}
	}
	return frame
}

// matchEdges pairs placement edges under each matched pair of parent definitions.
// Edges are only compared when their children are the same matched definition. A
// repeated part is assigned by name when names are meaningful, otherwise by the
// cheapest placement assignment.
func matchEdges(b, h *graph.Assembly, bh map[string]string, ambiguous map[string]bool, o Options) []EdgeMatch {
	out := []EdgeMatch{} // a report has a list here, also without placements
	matchedB, matchedH := map[string]bool{}, map[string]bool{}
	centre, worldB, worldH := centres(b), worlds(b), worlds(h)

	parents := make([]string, 0, len(bh))
	for bk := range bh {
		parents = append(parents, bk)
	}
	sort.Strings(parents)
	for _, pb := range parents {
		ph := bh[pb]
		groups := map[string][2][]*graph.Edge{}
		for _, e := range b.Children[pb] {
			if hc, ok := bh[e.Child]; ok {
				g := groups[hc]
				g[0] = append(g[0], e)
				groups[hc] = g
			}
		}
		for _, e := range h.Children[ph] {
			if _, ok := groups[e.Child]; ok || hasBase(bh, e.Child) {
				g := groups[e.Child]
				g[1] = append(g[1], e)
				groups[e.Child] = g
			}
		}
		keys := make([]string, 0, len(groups))
		for k := range groups {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, hc := range keys {
			g := groups[hc]
			if len(g[0]) > 0 {
				out = append(out, matchGroup(g[0], g[1], centre[g[0][0].Child], newFrame(worldB[pb], worldH[ph]), o, matchedB, matchedH)...)
			}
		}
	}

	// Leftover edges: added or removed, unless the same child moved to another parent.
	var removed, added []*graph.Edge
	for _, k := range sortedEdgeKeys(b) {
		e := b.Edges[k]
		if !matchedB[k] {
			removed = append(removed, e)
		}
	}
	for _, k := range sortedEdgeKeys(h) {
		e := h.Edges[k]
		if !matchedH[k] {
			added = append(added, e)
		}
	}
	usedAdded := map[string]bool{}
	for _, rb := range removed {
		hc, ok := bh[rb.Child]
		status := "removed"
		if ambiguous[rb.Parent] || ambiguous[rb.Child] {
			status = "unresolved"
		}
		if ok {
			for _, ah := range added {
				if usedAdded[ah.Key] || ah.Child != hc || bh[rb.Parent] == ah.Parent {
					continue
				}
				if o.Names && !IsGeneric(rb.Name) && normalizeName(rb.Name) != normalizeName(ah.Name) {
					continue
				}
				usedAdded[ah.Key] = true
				out = append(out, EdgeMatch{Base: rb.Key, Head: ah.Key, Method: "reparent", Status: "reparented",
					Evidence: []Evidence{{Signal: "same_child_new_parent", Value: 1,
						Detail: fmt.Sprintf("%s -> %s", b.Defs[rb.Parent].Name, h.Defs[ah.Parent].Name)}}})
				status = ""
				break
			}
		}
		if status != "" {
			out = append(out, EdgeMatch{Base: rb.Key, Method: "none", Status: status})
		}
	}
	for _, ah := range added {
		if usedAdded[ah.Key] {
			continue
		}
		status := "added"
		if ambiguous[ah.Parent] || ambiguous[ah.Child] {
			status = "unresolved"
		}
		out = append(out, EdgeMatch{Head: ah.Key, Method: "none", Status: status})
	}
	return out
}

func hasBase(bh map[string]string, head string) bool {
	for _, v := range bh {
		if v == head {
			return true
		}
	}
	return false
}

func sortedEdgeKeys(a *graph.Assembly) []string {
	ks := make([]string, 0, len(a.Edges))
	for k := range a.Edges {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

var counterSuffix = regexp.MustCompile(`[\s_\-.:]*(\(\d+\)|\d+|v\d+)$`)

// stem drops an exporter's occurrence counter ("M3x25 SHCS:2", "Bolt (3)").
func stem(name string) string {
	n := normalizeName(name)
	for {
		t := strings.TrimSpace(counterSuffix.ReplaceAllString(n, ""))
		if t == n || t == "" {
			return n
		}
		n = t
	}
}

// countersOnly: the names in a group of identical parts differ only by a counter,
// which exporters renumber freely, so they say nothing about which is which.
func countersOnly(es []*graph.Edge) bool {
	if len(es) < 2 {
		return false
	}
	s := stem(es[0].Name)
	for _, e := range es[1:] {
		if stem(e.Name) != s {
			return false
		}
	}
	return true
}

// matchGroup pairs the placements of one part, or of one sub-assembly. centre is a point of it that
// is followed in both revisions. frame leads from the old axes of the parent to the new ones.
func matchGroup(eb, eh []*graph.Edge, centre, frame graph.Mat, o Options, matchedB, matchedH map[string]bool) []EdgeMatch {
	var out []EdgeMatch
	used := map[*graph.Edge]bool{}
	var restB []*graph.Edge
	if o.Names && !countersOnly(eb) && !countersOnly(eh) {
		byName := map[string][]*graph.Edge{}
		for _, e := range eh {
			if !IsGeneric(e.Name) {
				n := normalizeName(e.Name)
				byName[n] = append(byName[n], e)
			}
		}
		countB := map[string]int{}
		for _, e := range eb {
			countB[normalizeName(e.Name)]++
		}
		for _, e := range eb {
			n := normalizeName(e.Name)
			if !IsGeneric(e.Name) && countB[n] == 1 && len(byName[n]) == 1 && !used[byName[n][0]] {
				x := byName[n][0]
				used[x] = true
				matchedB[e.Key], matchedH[x.Key] = true, true
				out = append(out, EdgeMatch{Base: e.Key, Head: x.Key, Method: "name", Status: "matched",
					Evidence: []Evidence{{Signal: "instance_name", Value: 1, Detail: e.Name}}})
				continue
			}
			restB = append(restB, e)
		}
	} else {
		restB = eb
	}
	var restH []*graph.Edge
	for _, e := range eh {
		if !used[e] {
			restH = append(restH, e)
		}
	}
	if len(restB) == 0 || len(restH) == 0 {
		return out
	}
	// Placement assignment. Score is high for nearby placements; any pairing is
	// allowed because a moved part is still the same part.
	place := func(es []*graph.Edge, frame graph.Mat) (at []graph.Mat, mean [3]float64) {
		for _, e := range es {
			m := frame.Mul(e.Transform).Mul(centre)
			at = append(at, m)
			for k, v := range m.Translation() {
				mean[k] += v / float64(len(es))
			}
		}
		return at, mean
	}
	atH, meanH := place(restH, graph.Identity)
	var atB []graph.Mat
	var got []int
	best := -1.0
	try := func(at []graph.Mat, shift [3]float64) {
		score := make([][]float64, len(at))
		for i, m := range at {
			m[3], m[7], m[11] = m[3]+shift[0], m[7]+shift[1], m[11]+shift[2]
			score[i] = make([]float64, len(atH))
			for j, x := range atH {
				score[i][j] = 1 / (1 + placementCost(m, x))
			}
		}
		pairs, total := assign(score, 0), 0.0
		for i, j := range pairs {
			if j >= 0 {
				total += score[i][j]
			}
		}
		if total > best+clearlyBetter {
			atB, got, best = at, pairs, total
		}
	}
	// The parts are where they were in their parent. If the parent has new axes, they fit better
	// where they were in the model, and if it has a new origin, without the shift that the whole
	// group has. One part that moved far must not shift the others.
	for _, f := range slices.Compact([]graph.Mat{graph.Identity, frame}) {
		at, mean := place(restB, f)
		try(at, [3]float64{})
		if len(restB) == len(restH) && len(restB) > 1 {
			try(at, [3]float64{meanH[0] - mean[0], meanH[1] - mean[1], meanH[2] - mean[2]})
		}
	}
	countChanged := len(restB) != len(restH)
	// Identical repeats are told apart by placement. If the count changed and every
	// survivor stayed put, the vacated (or new) placement is the removed (or added)
	// part. If a survivor also moved, "this one moved" and "a different one was
	// removed" both fit, so the pairing is marked ambiguous.
	for i, j := range got {
		if j < 0 {
			continue
		}
		e, x := restB[i], restH[j]
		matchedB[e.Key], matchedH[x.Key] = true, true
		status := "matched"
		cost := placementCost(atB[i], atH[j])
		ev := []Evidence{{Signal: "placement_cost", Value: math.Round(cost*1e6) / 1e6}}
		// With anonymous repeats, a count change plus a moved survivor can be read
		// two ways (this one moved, or a different one was removed). Ask.
		if countChanged && graph.TranslationDistance(atB[i], atH[j]) > SameTranslationMM {
			status = "ambiguous"
			ev = append(ev, Evidence{Signal: "count_changed", Value: 1,
				Detail: "identical repeats are interchangeable; confirm which instance was removed or added"})
		}
		out = append(out, EdgeMatch{Base: e.Key, Head: x.Key, Method: "placement", Status: status, Evidence: ev})
	}
	return out
}
