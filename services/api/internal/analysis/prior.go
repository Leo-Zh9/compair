package analysis

import (
	"strings"

	"github.com/Leo-Zh9/compair/services/api/internal/graph"
	"github.com/Leo-Zh9/compair/services/api/internal/match"
)

// PriorFrom maps the base revision's analysis onto the head revision through the
// instance matches. A head occurrence is unchanged when every edge on its path
// matched and it lands on the same geometry at the same world placement.
func PriorFrom(b, h *graph.Assembly, m *match.Result, base *Output, limit int) (*Prior, error) {
	edgeHB := map[string]string{}
	for _, e := range m.Edges {
		if e.Status == "matched" && e.Base != "" && e.Head != "" {
			edgeHB[e.Head] = e.Base
		}
	}
	bocc, err := PartOccurrences(b, limit)
	if err != nil {
		return nil, err
	}
	hocc, err := PartOccurrences(h, limit)
	if err != nil {
		return nil, err
	}
	byID := map[string]Occ{}
	for _, o := range bocc {
		byID[o.ID] = o
	}
	headToBase := map[string]string{}
	p := &Prior{Candidates: map[[2]string]bool{}, Unchanged: map[string]bool{}}
	for _, o := range hocc {
		var parts []string
		ok := true
		for _, e := range strings.Split(o.ID, "/") {
			be, found := edgeHB[e]
			if !found {
				ok = false
				break
			}
			parts = append(parts, be)
		}
		if !ok {
			continue
		}
		bid := strings.Join(parts, "/")
		bo, found := byID[bid]
		if !found || bo.Geometry != o.Geometry || !samePlace(bo.World, o.World) {
			continue
		}
		p.Unchanged[o.ID] = true
		headToBase[o.ID] = bid
	}
	baseToHead := map[string]string{}
	for hid, bid := range headToBase {
		baseToHead[bid] = hid
	}
	for _, pr := range base.Pairs {
		ha, ok1 := baseToHead[pr.A]
		hb, ok2 := baseToHead[pr.B]
		if ok1 && ok2 {
			p.Candidates[[2]string{ha, hb}] = true
		}
	}
	return p, nil
}

// samePlace uses the canonical form, the same rounding the cache keys use.
func samePlace(a, b graph.Mat) bool { return a.Canonical() == b.Canonical() }
