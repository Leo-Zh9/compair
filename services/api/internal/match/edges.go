package match

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"

	"github.com/Leo-Zh9/datum/services/api/internal/graph"
)

// Placement cost: 1 rad of rotation counts like this many mm of translation.
const radToMM = 100.0

// Placements closer than this are treated as the same placement.
const (
	SameTranslationMM = 1e-3
	SameRotationRad   = 1e-6
)

func placementCost(a, b graph.Mat) float64 {
	return graph.TranslationDistance(a, b) + radToMM*graph.RotationAngle(a, b)
}

func samePlacement(a, b graph.Mat) bool {
	return graph.TranslationDistance(a, b) <= SameTranslationMM && graph.RotationAngle(a, b) <= SameRotationRad
}

// matchEdges pairs placement edges under each matched pair of parent definitions.
// Edges are only compared when their children are the same matched definition. A
// repeated part is assigned by name when names are meaningful, otherwise by the
// cheapest placement assignment.
func matchEdges(b, h *graph.Assembly, bh map[string]string, ambiguous map[string]bool, o Options) []EdgeMatch {
	var out []EdgeMatch
	matchedB, matchedH := map[string]bool{}, map[string]bool{}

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
			out = append(out, matchGroup(g[0], g[1], o, matchedB, matchedH)...)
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

func matchGroup(eb, eh []*graph.Edge, o Options, matchedB, matchedH map[string]bool) []EdgeMatch {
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
	// Factor out a shift the whole group shares (a re-framed parent), so the
	// assignment pairs parts by where they are relative to each other.
	var shift [3]float64
	if len(restB) == len(restH) && len(restB) > 1 {
		for _, e := range restH {
			t := e.Transform.Translation()
			for k := range shift {
				shift[k] += t[k] / float64(len(restH))
			}
		}
		for _, e := range restB {
			t := e.Transform.Translation()
			for k := range shift {
				shift[k] -= t[k] / float64(len(restB))
			}
		}
	}
	score := make([][]float64, len(restB))
	for i, e := range restB {
		score[i] = make([]float64, len(restH))
		bt := e.Transform
		bt[3], bt[7], bt[11] = bt[3]+shift[0], bt[7]+shift[1], bt[11]+shift[2]
		for j, x := range restH {
			score[i][j] = 1 / (1 + placementCost(bt, x.Transform))
		}
	}
	got := assign(score, 0)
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
		cost := placementCost(e.Transform, x.Transform)
		ev := []Evidence{{Signal: "placement_cost", Value: math.Round(cost*1e6) / 1e6}}
		// With anonymous repeats, a count change plus a moved survivor can be read
		// two ways (this one moved, or a different one was removed). Ask.
		if countChanged && !samePlacement(e.Transform, x.Transform) {
			status = "ambiguous"
			ev = append(ev, Evidence{Signal: "count_changed", Value: 1,
				Detail: "identical repeats are interchangeable; confirm which instance was removed or added"})
		}
		out = append(out, EdgeMatch{Base: e.Key, Head: x.Key, Method: "placement", Status: status, Evidence: ev})
	}
	return out
}
