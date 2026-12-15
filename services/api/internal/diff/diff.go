// Package diff turns a match result into change records and a BOM difference.
package diff

import (
	"fmt"
	"math"
	"sort"

	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
	"github.com/Leo-Zh9/datum/services/api/internal/graph"
	"github.com/Leo-Zh9/datum/services/api/internal/match"
)

const (
	Added             = "added"
	Removed           = "removed"
	GeometryModified  = "geometry_modified"
	GeometryUnknown   = "geometry_inconclusive"
	PositionModified  = "position_modified"
	QuantityChanged   = "quantity_changed"
	MetadataChanged   = "metadata_changed"
	HierarchyChanged  = "hierarchy_changed"
	UnresolvedIdentity = "unresolved_identity"
)

// Equivalence answers whether two part definitions have the same geometry. The
// geometry worker implements it with a boolean symmetric difference.
type Equivalence interface {
	Compare(pairs []GeomPair) (map[GeomPair]GeomResult, error)
}

type GeomPair struct{ Base, Head string } // B-rep hashes

type GeomResult struct {
	State    string         `json:"state"` // equivalent | different | inconclusive
	Evidence map[string]any `json:"evidence"`
}

type Change struct {
	Category string         `json:"category"`
	Level    string         `json:"level"` // definition | instance
	Base     string         `json:"base,omitempty"`
	Head     string         `json:"head,omitempty"`
	Name     string         `json:"name"`
	Field    string         `json:"field,omitempty"`
	Before   any            `json:"before,omitempty"`
	After    any            `json:"after,omitempty"`
	Evidence any            `json:"evidence,omitempty"`
}

type BOMLine struct {
	Base     string `json:"base,omitempty"`
	Head     string `json:"head,omitempty"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	BaseQty  int    `json:"base_qty"`
	HeadQty  int    `json:"head_qty"`
	Delta    int    `json:"delta"`
}

type Report struct {
	Matcher    string            `json:"matcher"`
	Changes    []Change          `json:"changes"`
	BOM        []BOMLine         `json:"bom"`
	Impacted   []Impact          `json:"impacted_assemblies"`
	Matches    *match.Result     `json:"matches"`
	Counts     map[string]int    `json:"counts"`
}

// Impact: an assembly that contains a changed definition. Structural dependency
// only; it says the assembly may need review, not that it is wrong.
type Impact struct {
	Head    string   `json:"head"`
	Name    string   `json:"name"`
	Because []string `json:"because"`
}

func Compute(b, h *graph.Assembly, m *match.Result, eq Equivalence) (*Report, error) {
	r := &Report{Matcher: m.Options.Name, Matches: m, Counts: map[string]int{}}
	add := func(c Change) {
		r.Changes = append(r.Changes, c)
		r.Counts[c.Category]++
	}

	// Geometry: matched parts with different kernel data need the exact check.
	var pairs []GeomPair
	for _, dm := range m.Defs {
		if dm.Status != "matched" {
			continue
		}
		db, dh := b.Defs[dm.Base], h.Defs[dm.Head]
		if db.Kind == "part" && dh.Kind == "part" && db.Geometry != dh.Geometry {
			pairs = append(pairs, GeomPair{db.Geometry, dh.Geometry})
		}
	}
	geo := map[GeomPair]GeomResult{}
	if len(pairs) > 0 && eq != nil {
		var err error
		if geo, err = eq.Compare(dedupe(pairs)); err != nil {
			return nil, fmt.Errorf("geometry comparison: %w", err)
		}
	}

	changedHead := map[string][]string{} // head def -> reasons, for impact
	for _, dm := range m.Defs {
		switch dm.Status {
		case "added":
			d := h.Defs[dm.Head]
			add(Change{Category: Added, Level: "definition", Head: dm.Head, Name: d.Name})
			changedHead[dm.Head] = append(changedHead[dm.Head], Added)
		case "removed":
			d := b.Defs[dm.Base]
			add(Change{Category: Removed, Level: "definition", Base: dm.Base, Name: d.Name})
		case "ambiguous":
			add(Change{Category: UnresolvedIdentity, Level: "definition", Base: dm.Base, Head: dm.Head,
				Name: b.Defs[dm.Base].Name, Evidence: dm.Candidates})
		case "matched":
			db, dh := b.Defs[dm.Base], h.Defs[dm.Head]
			if db.Kind == "part" && db.Geometry != dh.Geometry {
				g, ok := geo[GeomPair{db.Geometry, dh.Geometry}]
				switch {
				case !ok:
					add(Change{Category: GeometryUnknown, Level: "definition", Base: dm.Base, Head: dm.Head,
						Name: dh.Name, Evidence: "no exact geometry check was run"})
					changedHead[dm.Head] = append(changedHead[dm.Head], GeometryUnknown)
				case g.State == "different":
					add(Change{Category: GeometryModified, Level: "definition", Base: dm.Base, Head: dm.Head,
						Name: dh.Name, Before: propSummary(db.Props), After: propSummary(dh.Props), Evidence: g.Evidence})
					changedHead[dm.Head] = append(changedHead[dm.Head], GeometryModified)
				case g.State == "inconclusive":
					add(Change{Category: GeometryUnknown, Level: "definition", Base: dm.Base, Head: dm.Head,
						Name: dh.Name, Evidence: g.Evidence})
					changedHead[dm.Head] = append(changedHead[dm.Head], GeometryUnknown)
				}
			}
			if db.Name != dh.Name && !(match.IsGeneric(db.Name) && match.IsGeneric(dh.Name)) {
				add(Change{Category: MetadataChanged, Level: "definition", Base: dm.Base, Head: dm.Head,
					Name: dh.Name, Field: "name", Before: db.Name, After: dh.Name, Evidence: dm.Evidence})
			}
			if !sameColor(db.Color, dh.Color) {
				add(Change{Category: MetadataChanged, Level: "definition", Base: dm.Base, Head: dm.Head,
					Name: dh.Name, Field: "color", Before: db.Color, After: dh.Color})
			}
		}
	}

	for _, em := range m.Edges {
		switch em.Status {
		case "added":
			e := h.Edges[em.Head]
			add(Change{Category: Added, Level: "instance", Head: em.Head, Name: edgeName(h, e)})
			changedHead[e.Parent] = append(changedHead[e.Parent], "instance added")
		case "removed":
			e := b.Edges[em.Base]
			add(Change{Category: Removed, Level: "instance", Base: em.Base, Name: edgeName(b, e)})
			if hp, ok := m.DefMap[e.Parent]; ok {
				changedHead[hp] = append(changedHead[hp], "instance removed")
			}
		case "unresolved", "ambiguous":
			name := ""
			if em.Base != "" {
				name = edgeName(b, b.Edges[em.Base])
			} else {
				name = edgeName(h, h.Edges[em.Head])
			}
			add(Change{Category: UnresolvedIdentity, Level: "instance", Base: em.Base, Head: em.Head, Name: name,
				Evidence: em.Evidence})
		case "reparented":
			eb, eh := b.Edges[em.Base], h.Edges[em.Head]
			add(Change{Category: HierarchyChanged, Level: "instance", Base: em.Base, Head: em.Head,
				Name: edgeName(h, eh), Before: b.Defs[eb.Parent].Name, After: h.Defs[eh.Parent].Name})
			changedHead[eh.Parent] = append(changedHead[eh.Parent], "instance moved in")
			if hp, ok := m.DefMap[eb.Parent]; ok {
				changedHead[hp] = append(changedHead[hp], "instance moved out")
			}
		case "matched":
			eb, eh := b.Edges[em.Base], h.Edges[em.Head]
			if !samePlacement(eb.Transform, eh.Transform) {
				add(Change{Category: PositionModified, Level: "instance", Base: em.Base, Head: em.Head,
					Name: edgeName(h, eh), Before: eb.Transform.Translation(), After: eh.Transform.Translation(),
					Evidence: map[string]float64{
						"translation_mm": round6(graph.TranslationDistance(eb.Transform, eh.Transform)),
						"rotation_deg":   round6(graph.RotationAngle(eb.Transform, eh.Transform) * 180 / math.Pi)}})
				changedHead[eh.Parent] = append(changedHead[eh.Parent], "instance moved")
			}
			if eb.Name != eh.Name && !match.IsGeneric(eb.Name) && !match.IsGeneric(eh.Name) {
				add(Change{Category: MetadataChanged, Level: "instance", Base: em.Base, Head: em.Head,
					Name: eh.Name, Field: "name", Before: eb.Name, After: eh.Name})
			}
		}
	}

	r.BOM = bom(b, h, m)
	for _, l := range r.BOM {
		if l.Delta != 0 {
			add(Change{Category: QuantityChanged, Level: "definition", Base: l.Base, Head: l.Head, Name: l.Name,
				Before: l.BaseQty, After: l.HeadQty})
		}
	}
	r.Impacted = impacted(h, changedHead)
	sort.SliceStable(r.Changes, func(i, j int) bool { return r.Changes[i].Category < r.Changes[j].Category })
	return r, nil
}

func samePlacement(a, b graph.Mat) bool {
	return graph.TranslationDistance(a, b) <= match.SameTranslationMM && graph.RotationAngle(a, b) <= match.SameRotationRad
}

func round6(v float64) float64 { return math.Round(v*1e6) / 1e6 }

func dedupe(p []GeomPair) []GeomPair {
	seen := map[GeomPair]bool{}
	var out []GeomPair
	for _, x := range p {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	return out
}

func sameColor(a, b []float64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if math.Abs(a[i]-b[i]) > 1e-3 {
			return false
		}
	}
	return true
}

func edgeName(a *graph.Assembly, e *graph.Edge) string {
	child := a.Defs[e.Child].Name
	parent := a.Defs[e.Parent].Name
	if e.Name != "" && !match.IsGeneric(e.Name) {
		return parent + " / " + e.Name + " (" + child + ")"
	}
	return parent + " / " + child
}

func propSummary(p *extraction.Props) map[string]any {
	if p == nil {
		return nil
	}
	return map[string]any{"volume_mm3": round6(p.Volume), "area_mm2": round6(p.Area), "dims_mm": p.Dims,
		"faces": p.Faces}
}

func bom(b, h *graph.Assembly, m *match.Result) []BOMLine {
	qb, qh := b.Quantities(), h.Quantities()
	var out []BOMLine
	seenH := map[string]bool{}
	for _, k := range b.DefKeys() {
		if k == b.Root {
			continue
		}
		l := BOMLine{Base: k, Name: b.Defs[k].Name, Kind: b.Defs[k].Kind, BaseQty: qb[k]}
		if hk, ok := m.DefMap[k]; ok {
			l.Head, l.HeadQty, l.Name = hk, qh[hk], h.Defs[hk].Name
			seenH[hk] = true
		}
		l.Delta = l.HeadQty - l.BaseQty
		out = append(out, l)
	}
	for _, k := range h.DefKeys() {
		if k == h.Root || seenH[k] {
			continue
		}
		out = append(out, BOMLine{Head: k, Name: h.Defs[k].Name, Kind: h.Defs[k].Kind, HeadQty: qh[k], Delta: qh[k]})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func impacted(h *graph.Assembly, changed map[string][]string) []Impact {
	because := map[string]map[string]bool{}
	for def, reasons := range changed {
		targets := h.Ancestors(def)
		if h.Defs[def].Kind == "assembly" {
			targets = append(targets, def)
		}
		for _, a := range targets {
			if because[a] == nil {
				because[a] = map[string]bool{}
			}
			for _, r := range reasons {
				because[a][h.Defs[def].Name+": "+r] = true
			}
		}
	}
	var out []Impact
	for a, set := range because {
		var rs []string
		for r := range set {
			rs = append(rs, r)
		}
		sort.Strings(rs)
		out = append(out, Impact{Head: a, Name: h.Defs[a].Name, Because: rs})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}
