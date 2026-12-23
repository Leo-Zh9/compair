package match

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"

	"github.com/Leo-Zh9/datum/services/api/internal/graph"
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

// matchEdges pairs placement edges under each matched pair of parent definitions.
// Edges are only compared when their children are the same matched definition. A
// repeated part is assigned by name when names are meaningful, otherwise by the
// cheapest placement assignment.
func matchEdges(b, h *graph.Assembly, bh map[string]string, ambiguous map[string]bool, o Options) []EdgeMatch {
	var out []EdgeMatch
	matchedB, matchedH := map[string]bool{}, map[string]bool{}
	centre := centres(b)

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
				out = append(out, matchGroup(g[0], g[1], centre[g[0][0].Child], o, matchedB, matchedH)...)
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
// is followed in both revisions.
func matchGroup(eb, eh []*graph.Edge, centre graph.Mat, o Options, matchedB, matchedH map[string]bool) []EdgeMatch {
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
	place := func(es []*graph.Edge) (at []graph.Mat, mean [3]float64) {
		for _, e := range es {
			m := e.Transform.Mul(centre)
			at = append(at, m)
			for k, v := range m.Translation() {
				mean[k] += v / float64(len(es))
			}
		}
		return at, mean
	}
	atB, meanB := place(restB)
	atH, meanH := place(restH)
	pair := func(shift [3]float64) (got []int, total float64) {
		score := make([][]float64, len(atB))
		for i, m := range atB {
			m[3], m[7], m[11] = m[3]+shift[0], m[7]+shift[1], m[11]+shift[2]
			score[i] = make([]float64, len(atH))
			for j, x := range atH {
				score[i][j] = 1 / (1 + placementCost(m, x))
			}
		}
		got = assign(score, 0)
		for i, j := range got {
			if j >= 0 {
				total += score[i][j]
			}
		}
		return got, total
	}
	got, total := pair([3]float64{})
	// If the parent has a new origin, the whole group has the same shift. Then the parts fit
	// better without it. One part that moved far must not shift the others.
	if len(restB) == len(restH) && len(restB) > 1 {
		if other, fit := pair([3]float64{meanH[0] - meanB[0], meanH[1] - meanB[1], meanH[2] - meanB[2]}); fit > total {
			got = other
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
