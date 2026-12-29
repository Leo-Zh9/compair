// Package diff turns a match result into change records and a BOM difference.
package diff

import (
	"cmp"
	"fmt"
	"maps"
	"math"
	"reflect"
	"slices"
	"sort"
	"strings"

	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
	"github.com/Leo-Zh9/compair/services/api/internal/graph"
	"github.com/Leo-Zh9/compair/services/api/internal/match"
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

// TimedOut is set in the evidence of an inconclusive result when the check did not finish.
const TimedOut = "timed_out"

// Rounding is set in the evidence of an inconclusive result when the shapes agree to within the
// rounding of their files. It says how far apart that is, in mm.
const Rounding = "rounding_mm"

// aligned says whether the check found how the two shapes lie on each other.
func (g GeomResult) aligned() bool {
	return g.State == "equivalent" || g.Evidence[Rounding] != nil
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
	// A part that is new or gone is one change to a reader, but has records of its own for
	// each placement and the quantity. One record gets the quantity, the others repeat it.
	Quantity *[2]int        `json:"quantity,omitempty"` // before and after
	Repeats  bool           `json:"repeats,omitempty"`
}

// TimedOut says whether the shape check of this part did not finish.
func (c Change) TimedOut() bool {
	e, _ := c.Evidence.(map[string]any)
	return e[TimedOut] == true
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
	// Placement edges whose transform changed while every part below them stayed
	// put in world space: the exporter moved a frame and compensated.
	Reframed   int               `json:"reframed_placements"`
	// The world transform most matched parts agree on, when it is not the identity:
	// the exporter put the whole model somewhere else. Moves are judged after it.
	Registration *Registration   `json:"registration,omitempty"`
	// Parts that only turned about their axis of mass symmetry; not listed as moves.
	SymmetricSpins int           `json:"symmetric_spins"`
	Changes    []Change          `json:"changes"`
	BOM        []BOMLine         `json:"bom"`
	// Parts grouped by identical geometry: what you would buy or print. Exporters
	// such as Fusion 360 give every placed screw its own definition, which splits
	// the per-definition BOM into many one-off lines.
	GeometryBOM []BOMLine        `json:"geometry_bom"`
	Impacted   []Impact          `json:"impacted_assemblies"`
	Matches    *match.Result     `json:"matches"`
	Counts     map[string]int    `json:"counts"`
	Undrawn    []Undrawn         `json:"undrawn,omitempty"`
	Remarks    []Remark          `json:"remarks,omitempty"`
}

// Undrawn is a part with faces that the CAD kernel cannot make triangles for. The comparison uses the
// exact surfaces, so only the 3D view misses them.
type Undrawn struct {
	Name string `json:"name"`
	Base int    `json:"base"`
	Head int    `json:"head"`
}

// Remark is something to say that is not in the list of changes. The browser writes the same.
// The comment prints it, so it holds no words from a file.
type Remark struct {
	Kind    string `json:"kind"`
	Text    string `json:"text"`
	Differs bool   `json:"differs"`
}

// undrawn lists the parts that the 3D view shows with a hole. Copies with the same name and shape count once.
func (r *Report) undrawn(b, h *graph.Assembly, m *match.Result) {
	faces := func(a *graph.Assembly, key string) (name, geometry string, n int) {
		if d := a.Defs[key]; d != nil && d.Props != nil {
			return d.Name, d.Geometry, d.Props.UndrawnFaces
		}
		return
	}
	seen, total := map[[3]string]bool{}, 0
	for _, dm := range m.Defs {
		name, base, nb := faces(b, dm.Base)
		newName, head, nh := faces(h, dm.Head)
		if newName != "" {
			name = newName
		}
		key := [3]string{name, base, head}
		if nb+nh == 0 || seen[key] {
			continue
		}
		seen[key] = true
		total += max(nb, nh)
		r.Undrawn = append(r.Undrawn, Undrawn{name, nb, nh})
	}
	if total > 0 {
		r.Remarks = append(r.Remarks, Remark{Kind: "left_out", Text: fmt.Sprintf("The 3D view leaves out %s of %s that could not be drawn.",
			plural(total, "face"), plural(len(r.Undrawn), "part"))})
	}
}

func plural(n int, noun string) string {
	if n != 1 {
		noun += "s"
	}
	return fmt.Sprintf("%d %s", n, noun)
}

// Impact: an assembly that contains a changed definition. Structural dependency
// only; it says the assembly may need review, not that it is wrong.
type Impact struct {
	Head    string   `json:"head"`
	Name    string   `json:"name"`
	Because []string `json:"because"`
}

func Compute(b, h *graph.Assembly, m *match.Result, eq Equivalence) (*Report, error) {
	r := &Report{Matcher: m.Options.Name, Matches: m, Changes: []Change{}, Counts: map[string]int{}}
	add := func(c Change) {
		// A nil list or map in an any field is written as null instead of being left out.
		for _, v := range []*any{&c.Before, &c.After, &c.Evidence} {
			if x := reflect.ValueOf(*v); (x.Kind() == reflect.Slice || x.Kind() == reflect.Map) && x.IsNil() {
				*v = nil
			}
		}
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

	world := worldMoves(b, h, m, geo)
	r.Registration = world.reg
	r.SymmetricSpins = world.spins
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
					before, after := propSummary(db.Props), propSummary(dh.Props)
					if before != nil && after != nil {
						before["dims_mm"], after["dims_mm"] = withoutNoise(db.Props.Dims, dh.Props.Dims)
					}
					add(Change{Category: GeometryModified, Level: "definition", Base: dm.Base, Head: dm.Head,
						Name: dh.Name, Before: before, After: after, Evidence: g.Evidence})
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
			if st := world.under[inFile]; st != nil && st.cause {
				add(Change{Category: PositionModified, Level: "definition", Base: dm.Base, Head: dm.Head,
					Name: dh.Name, Evidence: st.evidence()})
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
			edgeChanged := !samePlacement(eb.Transform, eh.Transform)
			st := world.under[em.Head]
			if st == nil {
				st = &edgeStats{}
			}
			if st.cause {
				before, after := withoutNoise(eb.Transform.Translation(), eh.Transform.Translation())
				evidence := st.evidence()
				evidence["translation_mm"] = round6(graph.TranslationDistance(eb.Transform, eh.Transform))
				evidence["rotation_deg"] = round6(graph.RotationAngle(eb.Transform, eh.Transform) * 180 / math.Pi)
				add(Change{Category: PositionModified, Level: "instance", Base: em.Base, Head: em.Head,
					Name: edgeName(h, eh), Before: before, After: after, Evidence: evidence})
				changedHead[eh.Parent] = append(changedHead[eh.Parent], "instance moved")
			} else if edgeChanged && st.moved == 0 {
				r.Reframed++
			}
			if eb.Name != eh.Name && !match.IsGeneric(eb.Name) && !match.IsGeneric(eh.Name) {
				add(Change{Category: MetadataChanged, Level: "instance", Base: em.Base, Head: em.Head,
					Name: eh.Name, Field: "name", Before: eb.Name, After: eh.Name})
			}
		}
	}

	r.undrawn(b, h, m)
	r.BOM = bom(b, h, m)
	r.GeometryBOM = geometryBOM(b, h, m)
	for _, l := range r.BOM {
		if l.Delta != 0 {
			add(Change{Category: QuantityChanged, Level: "definition", Base: l.Base, Head: l.Head, Name: l.Name,
				Before: l.BaseQty, After: l.HeadQty})
		}
	}
	joinRecords(r.Changes, b, h)
	r.Impacted = impacted(h, changedHead)
	sort.SliceStable(r.Changes, func(i, j int) bool { return r.Changes[i].Category < r.Changes[j].Category })
	return r, nil
}

// joinRecords gives an added or removed part its quantity, and marks the records that repeat it.
// One placement of a part that is in both revisions gets the quantity only when it is the
// whole reason for the difference.
func joinRecords(changes []Change, b, h *graph.Assembly) {
	type part struct {
		in  *graph.Assembly
		key string
	}
	records := map[part][]*Change{}
	placed := map[*Change]int{} // how often a placement occurs in the model
	counts := map[*graph.Assembly]map[string]int{b: b.Quantities(), h: h.Quantities()}
	for i := range changes {
		c := &changes[i]
		p := part{b, c.Base}
		if c.Category == Added {
			p = part{h, c.Head}
		} else if c.Category != Removed {
			continue
		}
		if c.Level == "instance" {
			e := p.in.Edges[p.key]
			placed[c], p.key = counts[p.in][e.Parent], e.Child
		}
		records[p] = append(records[p], c)
	}
	for i := range changes {
		q := &changes[i]
		if q.Category != QuantityChanged {
			continue
		}
		list := slices.Concat(records[part{b, q.Base}], records[part{h, q.Head}])
		row := slices.IndexFunc(list, func(c *Change) bool { return c.Level == "definition" })
		before, after := q.Before.(int), q.After.(int)
		if row < 0 {
			if q.Base == "" || q.Head == "" || len(list) != 1 || max(after-before, before-after) != placed[list[0]] ||
				(after > before) != (list[0].Category == Added) {
				continue
			}
			row = 0
		}
		for _, c := range append(list, q) {
			c.Repeats = c != list[row]
		}
		list[row].Quantity = &[2]int{before, after}
	}
}

func samePlacement(a, b graph.Mat) bool {
	return graph.TranslationDistance(a, b) <= match.SameTranslationMM && graph.RotationAngle(a, b) <= match.SameRotationRad
}

func round6(v float64) float64 { return math.Round(v*1e6) / 1e6 }

// withoutNoise prepares two measurements in mm for the report. An axis that differs
// by less than 0.0001 mm gets the same value on both sides. Rounding alone would
// still split two close values that lie on either side of a rounding step.
func withoutNoise(before, after [3]float64) ([3]float64, [3]float64) {
	for i := range before {
		if math.Abs(after[i]-before[i]) < 1e-4 {
			after[i] = before[i]
		}
		// Adding zero turns -0 into 0.
		before[i], after[i] = round6(before[i])+0, round6(after[i])+0
	}
	return before, after
}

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
	out := []BOMLine{}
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
	out := []Impact{}
	for a, set := range because {
		var rs []string
		for r := range set {
			rs = append(rs, r)
		}
		sort.Strings(rs)
		out = append(out, Impact{Head: a, Name: h.Defs[a].Name, Because: rs})
	}
	slices.SortFunc(out, func(a, b Impact) int { return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.Head, b.Head)) })
	return out
}

// World-space tolerances: alignment transforms come from a fit, so they carry a
// little more error than placements read from the file.
const (
	worldTranslationMM = 1e-3
	worldRotationRad   = 1e-5
	// A round part whose axis turned no further only turned about it.
	sameAxisRad = 4.4e-5
	// The moments that are equal on a round part, as a share of the largest one. A modelled thread
	// makes them differ by up to 1e-4 on real screws and inserts, and its axis is less exact.
	roundMoments, threadMoments = 1e-6, 1e-4
	threadAxisRad               = 0.1 * math.Pi / 180
	// Two lengths of a part. An export with 4 decimals of an inch can change one by 0.003 mm.
	sameLengthMM = 0.01
	// A part whose own placement did not change inherits the error of every placement
	// above it, and a small turn grows with distance.
	leftBehindMM  = 0.01
	leftBehindRad = 1e-4
	// Parts of a file with rounded positions scatter around the movement they share. This
	// only finds that movement. Whether a part moved is judged by the limits above.
	scatterMM  = 0.05
	scatterRad = 1e-4
	// Limits the search for the shift in a large model.
	maxTries = 64
)

type Registration struct {
	TranslationMM  [3]float64 `json:"translation_mm"`
	RotationDeg    float64    `json:"rotation_deg"`
	Agreeing       int        `json:"agreeing_occurrences"`
	NextLargest    int        `json:"next_largest_group"`
	Of             int        `json:"of_occurrences"`
}

type edgeStats struct {
	total, moved int
	stayed       int     // parts with a known frame that did not move or turn
	at           string  // the occurrence of this placement that is measured
	dt, dr       float64 // how far the centre of the parts below it moved, and how far they turned
	inPlace      bool    // the moved parts below are where they were: the model moved away
	cause        bool    // this placement is reported as moved
	sameShape    bool    // the only part of its file, and turned so that a feature may have moved instead
}

func (st *edgeStats) evidence() map[string]any {
	out := map[string]any{"world_translation_mm": round6(st.dt), "world_rotation_deg": round6(turn(st.dr))}
	if st.inPlace { // only the rest of the model moved
		out["stayed_in_place"] = true
	}
	if st.sameShape { // a feature that moved to the mirrored place looks the same
		out["same_shape_after_turn"] = true
	}
	return out
}

type worldState struct {
	reg          *Registration
	spins        int
	under        map[string]*edgeStats // head edge key -> part occurrences below it
	reoriginated map[string]bool       // head part def whose geometry sits elsewhere in its own frame
}

// inFile is the placement that worldMoves gives to a part that is a whole file.
const inFile = "(file)"

// placed puts such a part into an assembly, at the origin of the file.
func placed(a *graph.Assembly) *graph.Assembly {
	e := &graph.Edge{Key: inFile, Parent: inFile, Child: a.Root, Transform: graph.Identity}
	return &graph.Assembly{Root: inFile, Edges: map[string]*graph.Edge{inFile: e}, Children: map[string][]*graph.Edge{inFile: {e}},
		Defs: map[string]*extraction.Definition{inFile: {Key: inFile, Kind: "assembly"}, a.Root: a.Defs[a.Root]}}
}

// worldMoves compares every matched part occurrence in world space. A head part's
// geometry may sit elsewhere in its own frame than the base part's (the
// equivalence check returns the transform M with base ~ M * head), so the head
// placement is corrected by M^-1 before comparing.
func worldMoves(b, h *graph.Assembly, m *match.Result, geo map[GeomPair]GeomResult) worldState {
	ws := worldState{under: map[string]*edgeStats{}, reoriginated: map[string]bool{}}
	hb := map[string]string{}
	for _, e := range m.Edges {
		if e.Status == "matched" {
			hb[e.Head] = e.Base
		}
	}
	if b.Defs[b.Root].Kind == "part" && h.Defs[h.Root].Kind == "part" {
		b, h = placed(b), placed(h)
		hb[inFile] = inFile
	}
	align := map[string]graph.Mat{} // head def -> M^-1
	for bk, hk := range m.DefMap {
		db, dh := b.Defs[bk], h.Defs[hk]
		if dh.Kind != "part" || db.Geometry == dh.Geometry {
			continue
		}
		g, ok := geo[GeomPair{db.Geometry, dh.Geometry}]
		if !ok || !g.aligned() {
			continue
		}
		raw, ok := g.Evidence["transform"].([]any)
		if !ok || len(raw) != 16 {
			continue
		}
		var mt graph.Mat
		for i, v := range raw {
			f, _ := v.(float64)
			mt[i] = f
		}
		if graph.TranslationDistance(mt, graph.Identity) > worldTranslationMM || graph.RotationAngle(mt, graph.Identity) > worldRotationRad {
			align[hk] = mt.RigidInverse()
			ws.reoriginated[hk] = true
		}
	}
	bo, err1 := b.Occurrences(500000)
	ho, err2 := h.Occurrences(500000)
	if err1 != nil || err2 != nil {
		return ws
	}
	byID := map[string]graph.Occurrence{}
	for _, o := range bo {
		byID[o.ID()] = o
	}
	count := func(a *graph.Assembly, all []graph.Occurrence) (parts int) {
		for _, o := range all {
			if a.Defs[o.Def].Kind == "part" {
				parts++
			}
		}
		return parts
	}
	onePart := count(b, bo) == 1 && count(h, ho) == 1
	type pair struct {
		path      []string
		base, eff graph.Mat
		anchor    bool // geometry identical or proven equivalent: its frame is known
		def, was  string // head and base definition
	}
	modified := map[string]bool{}
	for bk, hk := range m.DefMap {
		db, dh := b.Defs[bk], h.Defs[hk]
		if dh.Kind == "part" && db.Geometry != dh.Geometry {
			if g, ok := geo[GeomPair{db.Geometry, dh.Geometry}]; !ok || !g.aligned() {
				modified[hk] = true
			}
		}
	}
	var pairs []pair
	for _, o := range ho {
		if h.Defs[o.Def].Kind != "part" || len(o.Path) == 0 {
			continue
		}
		bpath := make([]string, len(o.Path))
		ok := true
		for i, k := range o.Path {
			if bpath[i], ok = hb[k]; !ok {
				break
			}
		}
		if !ok {
			continue
		}
		bocc, found := byID[strings.Join(bpath, "/")]
		if !found {
			continue
		}
		eff := o.World
		if a, ok := align[o.Def]; ok {
			eff = eff.Mul(a)
		}
		pairs = append(pairs, pair{o.Path, bocc.World, eff, !modified[o.Def], o.Def, bocc.Def})
	}
	// Registration: the world transform G, with eff = G * base, that most parts share.
	shift := func(i int) graph.Mat { return pairs[i].eff.Mul(pairs[i].base.RigidInverse()) }
	var anchors []int
	groups := map[[12]float64]int{}
	key := make([][12]float64, len(pairs))
	for i, p := range pairs {
		if p.anchor {
			anchors = append(anchors, i)
			key[i] = coarse(shift(i))
			groups[key[i]]++
		}
	}
	// Rounding can split parts that moved together, so these groups only say whom to try first.
	sort.SliceStable(anchors, func(i, j int) bool { return groups[key[anchors[i]]] > groups[key[anchors[j]]] })
	split := func(parts []int, g graph.Mat, mm, rad float64) (with, without []int) {
		for _, i := range parts {
			if apart(g.Mul(pairs[i].base), pairs[i].eff, mm, rad) {
				without = append(without, i)
			} else {
				with = append(with, i)
			}
		}
		return with, without
	}
	// largest finds the biggest group of parts that share a movement, give or take rounding,
	// and the part in the middle of it. An outlier would make the others look moved.
	largest := func(parts []int) (g graph.Mat, group, rest []int, spread float64) {
		left := parts
		for try := 0; try < maxTries && len(left) > len(group); try++ {
			var near []int
			if near, left = split(left, shift(left[0]), scatterMM, scatterRad); len(near) > len(group) {
				group = near
			}
		}
		least := math.Inf(1)
		for _, i := range group[:min(len(group), maxTries)] {
			t, sum, most := shift(i), 0.0, 0.0
			for _, j := range group {
				d := graph.TranslationDistance(t.Mul(pairs[j].base), pairs[j].eff)
				sum, most = sum+d, max(most, d)
			}
			if sum < least {
				g, least, spread = t, sum, most
			}
		}
		_, rest = split(parts, g, scatterMM, scatterRad)
		return g, group, rest, spread
	}
	reg := graph.Identity
	g, with, rest, spread := largest(anchors)
	_, second, _, _ := largest(rest)
	// The parts must have moved further than they are apart. Otherwise some were nudged,
	// or only one of the files has rounded positions.
	mm, rad := worldTranslationMM, worldRotationRad
	if spread > worldTranslationMM {
		mm, rad = 2*spread, scatterRad
	}
	// A clear plurality, not only a majority: parts that spin about their own axis
	// or were renumbered scatter into small groups of their own.
	if len(with) >= 3 && len(with) >= 2*len(second) && apart(g, graph.Identity, mm, rad) {
		// Screws can move on their own or with the holes of an edited cover. However many
		// there are, that is a change in the model and not a shift of all of it, so the
		// kinds of part that went along must outnumber those that stayed where they were.
		moved, stayed := map[string]bool{}, map[string]bool{}
		for _, i := range with {
			moved[pairs[i].def] = true
		}
		for _, p := range pairs {
			still := !apart(p.base, p.eff, worldTranslationMM, worldRotationRad)
			if !p.anchor {
				still = 2*centroidShift(b, h, m, p.def, p.base, p.base, p.eff) < centroidShift(b, h, m, p.def, p.base, g.Mul(p.base), p.eff)
			}
			if still && !moved[p.def] {
				stayed[p.def] = true
			}
		}
		if len(moved) > 2*len(stayed) {
			reg = g
			ws.reg = &Registration{TranslationMM: reg.Translation(), RotationDeg: turn(graph.RotationAngle(reg, graph.Identity)),
				NextLargest: len(second), Of: len(anchors)}
		}
	}
	type move struct {
		pair
		dt, dr  float64 // dt is measured at the origin of the part
		lean    float64 // dr, but how far the axis turned if the part is round
		inPlace bool
	}
	var moves []move
	centres := map[string]*centre{} // occurrence of a placement -> centre of the parts below it
	for _, p := range pairs {
		want := reg.Mul(p.base)
		dt := graph.TranslationDistance(want, p.eff)
		dr := graph.RotationAngle(want, p.eff)
		moved := apart(want, p.eff, worldTranslationMM, worldRotationRad)
		inPlace := !apart(p.base, p.eff, worldTranslationMM, worldRotationRad)
		if moved && !p.anchor {
			// Changed geometry has no exact frame correspondence. Judge it by where
			// its mass sits: moved if the world centroid shifted by more than 2% of
			// the part's size. A heuristic, stated as such in the evidence.
			small := 0.02 * diag(h.Defs[p.def].Props)
			moved = centroidShift(b, h, m, p.def, p.base, want, p.eff) > small
			inPlace = centroidShift(b, h, m, p.def, p.base, p.base, p.eff) <= small
			dr = 0
		}
		stayed := !moved && p.anchor
		// p.eff places the old shape, so the axis and the centre are those of the old part.
		lean := dr
		old := b.Defs[p.was].Props
		if _, turn, round := axisTurn(old, want, p.eff, roundMoments); round && p.anchor {
			lean = turn
			c := translation(old.Centroid)
			if moved && turn <= sameAxisRad && graph.TranslationDistance(want.Mul(c), p.eff.Mul(c)) <= worldTranslationMM {
				moved = false
				ws.spins++
			}
		}
		if moved {
			moves = append(moves, move{p, dt, dr, lean, inPlace})
		} else if p.anchor && ws.reg != nil {
			ws.reg.Agreeing++
		}
		for i, k := range p.path {
			at := strings.Join(p.path[:i+1], "/")
			if centres[at] == nil {
				centres[at] = &centre{}
			}
			centres[at].add(b.Defs[p.was].Props, h.Defs[p.def].Props, want, p.eff, p.anchor)
			st := ws.under[k]
			if st == nil {
				st = &edgeStats{}
				ws.under[k] = st
			}
			st.total++
			if stayed {
				st.stayed++
			}
			if moved {
				if st.moved == 0 {
					st.at, st.inPlace = at, true
				}
				st.inPlace = st.inPlace && inPlace
				st.moved++
			}
		}
		if own, ok := align[p.def]; ok && onePart {
			ws.under[p.path[len(p.path)-1]].sameShape = lean > worldRotationRad &&
				graph.RotationAngle(own, graph.Identity) > worldRotationRad && sameBox(old, h.Defs[p.def].Props)
		}
	}
	// Equal screws that went to other places can point the same ways as before, only in another
	// order. Then each was held against the place of another one, and nobody turned them.
	byPlace := map[string]bool{}
	for _, e := range m.Edges {
		byPlace[e.Head] = e.Method == "placement"
	}
	alike := map[string][]int{}
	for i, mv := range moves {
		last, old, want := len(mv.path)-1, b.Defs[mv.was].Props, reg.Mul(mv.base)
		if _, turn, round := axisTurn(old, want, mv.eff, threadMoments); round && turn <= threadAxisRad && mv.anchor && byPlace[mv.path[last]] {
			c := translation(old.Centroid)
			if graph.TranslationDistance(want.Mul(c), mv.eff.Mul(c)) > old.Dims[1] { // further than it is wide
				k := strings.Join(append(slices.Clone(mv.path[:last]), mv.def), "/")
				alike[k] = append(alike[k], i)
			}
		}
	}
	for _, group := range alike {
		before := slices.Clone(group)
		for _, i := range group {
			if j := slices.IndexFunc(before, func(j int) bool {
				return graph.RotationAngle(reg.Mul(moves[j].base), moves[i].eff) <= threadAxisRad
			}); j >= 0 {
				before = slices.Delete(before, j, j+1)
			}
		}
		for _, i := range group {
			if len(before) == 0 && moves[i].lean > threadAxisRad {
				moves[i].lean = 0
			}
		}
	}
	changed := func(k string) bool { return !samePlacement(b.Edges[hb[k]].Transform, h.Edges[k].Transform) }
	for k, st := range ws.under {
		if child := h.Edges[k].Child; h.Defs[child].Kind == "part" {
			st.cause = st.moved > 0 && (changed(k) || ws.reoriginated[child])
		} else {
			st.cause = st.moved == st.total && changed(k)
		}
	}
	// The other moved parts kept their own placement: the model moved and left them
	// behind, or a sub-assembly around them moved and not all of it came along. Report
	// the highest placement that has nothing below it that stayed.
	var behind []move
	for _, mv := range moves {
		noise := mv.dt <= leftBehindMM && mv.dr <= leftBehindRad
		if !noise && !slices.ContainsFunc(mv.path, func(k string) bool { return ws.under[k].cause }) {
			behind = append(behind, mv)
		}
	}
	for _, mv := range behind {
		top := len(mv.path) - 1
		for i := top; i > 0 && !changed(mv.path[i]); i-- {
			// A definition placed twice shares its inner placements, so look past them.
			if ws.under[mv.path[i-1]].stayed == 0 {
				top = i - 1
			}
		}
		if st := ws.under[mv.path[top]]; !st.cause {
			st.cause, st.at, st.inPlace = true, strings.Join(mv.path[:top+1], "/"), mv.inPlace
		}
	}
	// Measure each reported placement at the centre of its parts. The origin can be far from
	// them, and a turn swings it a long way.
	for k, st := range ws.under {
		if !st.cause {
			continue
		}
		c := centres[st.at]
		st.dt, st.dr = graph.TranslationDistance(c.point(c.was), c.point(c.is)), 0
		if !modified[h.Edges[k].Child] { // the axes of an edited part are not known
			was, is := reg, graph.Identity
			for _, e := range strings.Split(st.at, "/") {
				was, is = was.Mul(b.Edges[hb[e]].Transform), is.Mul(h.Edges[e].Transform)
			}
			st.dr = c.turn(is.Mul(was.RigidInverse()))
		}
	}
	// A sub-assembly moved like the parts in it that have no move of their own.
	for _, mv := range moves {
		for i := len(mv.path) - 1; mv.anchor && i >= 0; i-- {
			st := ws.under[mv.path[i]]
			if st.cause && st.at == strings.Join(mv.path[:i+1], "/") {
				was := centres[st.at].point(centres[st.at].was)
				movement := mv.eff.Mul(reg.Mul(mv.base).RigidInverse())
				st.dt, st.dr = graph.TranslationDistance(was, movement.Mul(was)), mv.dr
				if i == len(mv.path)-1 {
					st.dr = mv.lean
				}
			}
			if st.cause {
				break // for the placements above, this part has a move of its own
			}
		}
	}
	return ws
}

// centre is the centre of mass of several parts, before and after, and how they turned.
// Parts without volume count only when no part has any.
type centre struct {
	was, is [3]float64 // sums
	weight  float64
	turns   []turning // one for each different rotation
}

type turning struct {
	by     graph.Mat
	weight float64
	axis   *[3]float64 // where it pointed, if only round parts with this axis turned like this
}

// angle leaves out how far a round part turned about its axis.
func (t turning) angle() float64 {
	if t.axis != nil {
		return between(*t.axis, rotate(t.by, *t.axis))
	}
	return graph.RotationAngle(t.by, graph.Identity)
}

func (c *centre) add(pb, ph *extraction.Props, want, eff graph.Mat, anchor bool) {
	w, was, is := 1e-9, graph.Identity, graph.Identity // the origin, when nothing better is known
	if pb != nil && ph != nil {
		was, is = centreOf(pb), centreOf(ph)
		if pb.Solids > 0 {
			w += math.Abs(pb.Volume)
		}
	}
	if anchor {
		is = was // eff is the placement of the old shape
	}
	by := eff.Mul(want.RigidInverse())
	t := turning{by: by, weight: w}
	if axis, _, round := axisTurn(pb, want, eff, roundMoments); round && anchor {
		t.axis = &axis
	}
	if i := slices.IndexFunc(c.turns, func(t turning) bool { return graph.RotationAngle(t.by, by) <= scatterRad }); i >= 0 {
		c.turns[i].weight += w
		if have := c.turns[i].axis; have != nil && (t.axis == nil || math.Sin(between(*have, *t.axis)) > scatterRad) {
			c.turns[i].axis = nil
		}
	} else {
		c.turns = append(c.turns, t)
	}
	a, z := want.Mul(was).Translation(), eff.Mul(is).Translation()
	for i := range a {
		c.was[i] += w * a[i]
		c.is[i] += w * z[i]
	}
	c.weight += w
}

// turn says how far the parts turned together. If they turned differently, the placement says it,
// unless it turned and no part went with it. Then only its axes changed, and what most of the
// volume did counts, or the smaller turn if there is no most.
func (c *centre) turn(placement graph.Mat) float64 {
	angle, best := graph.RotationAngle(placement, graph.Identity), c.turns[0]
	went := func(t turning) bool {
		if t.axis != nil { // it may also have turned about its axis
			return between(rotate(t.by, *t.axis), rotate(placement, *t.axis)) <= scatterRad
		}
		return len(c.turns) > 1 && graph.RotationAngle(t.by, placement) <= scatterRad
	}
	if len(c.turns) > 1 && angle <= scatterRad || slices.ContainsFunc(c.turns, went) {
		return angle
	}
	for _, t := range c.turns[1:] {
		if more := t.weight / best.weight; more > 1+1e-6 || more > 1-1e-6 && t.angle() < best.angle() {
			best = t
		}
	}
	return best.angle()
}

func (c *centre) point(sum [3]float64) graph.Mat {
	return translation([3]float64{sum[0] / c.weight, sum[1] / c.weight, sum[2] / c.weight})
}

// centreOf gives the centre of a part in its own frame.
// The centroid of an open surface comes from a volume integral that depends on the origin, so
// the middle of its box is used instead.
func centreOf(p *extraction.Props) graph.Mat {
	if p.Solids == 0 {
		return translation([3]float64{(p.BBox[0] + p.BBox[3]) / 2, (p.BBox[1] + p.BBox[4]) / 2, (p.BBox[2] + p.BBox[5]) / 2})
	}
	return translation(p.Centroid)
}

func translation(v [3]float64) graph.Mat {
	m := graph.Identity
	m[3], m[7], m[11] = v[0], v[1], v[2]
	return m
}

func apart(a, b graph.Mat, mm, rad float64) bool {
	return graph.TranslationDistance(a, b) > mm || graph.RotationAngle(a, b) > rad
}

// turn gives a world rotation in degrees. Below the tolerance it is noise, not a turn.
func turn(rad float64) float64 {
	if rad <= worldRotationRad {
		return 0
	}
	return rad * 180 / math.Pi
}

// coarse rounds a transform to steps of 0.01 mm and 1e-4 so near-equal transforms group.
func coarse(m graph.Mat) (out [12]float64) {
	for i := range out {
		perUnit := 1e4
		if i%4 == 3 {
			perUnit = 100
		}
		out[i] = math.Round(m[i] * perUnit)
	}
	return out
}

// axisTurn says how far a part turned from a to b, apart from any turn about its own axis,
// and where that axis pointed. round is false for a part without one.
// The axis is that of mass symmetry (the one whose moment differs from the other two, which
// are equal, give or take a share of the largest). Shape symmetry is not checked, so a hex head
// counts as round. The two ends are the same if the centre of mass is in the middle of the box,
// as in a dowel pin. A bolt turned end for end would have its head on the other side.
func axisTurn(p *extraction.Props, a, b graph.Mat, equal float64) (axis [3]float64, turn float64, round bool) {
	if p == nil || p.PrincipalAxes == nil {
		return axis, 0, false
	}
	m := p.PrincipalMoments
	scale := math.Max(math.Abs(m[2]), 1e-12)
	switch {
	case math.Abs(m[0]-m[1]) <= equal*scale && math.Abs(m[2]-m[1]) > 1e-3*scale:
		axis = p.PrincipalAxes[2]
	case math.Abs(m[1]-m[2]) <= equal*scale && math.Abs(m[0]-m[1]) > 1e-3*scale:
		axis = p.PrincipalAxes[0]
	default:
		return axis, 0, false
	}
	turn = between(rotate(a, axis), rotate(b, axis))
	middle := true
	for i, c := range p.Centroid {
		middle = middle && math.Abs(c-(p.BBox[i]+p.BBox[i+3])/2) <= 1e-4
	}
	if middle {
		turn = math.Min(turn, math.Pi-turn)
	}
	return rotate(a, axis), turn, true
}

func rotate(m graph.Mat, v [3]float64) (out [3]float64) {
	for r := range out {
		out[r] = m[r*4]*v[0] + m[r*4+1]*v[1] + m[r*4+2]*v[2]
	}
	return out
}

func between(a, b [3]float64) float64 {
	cross := math.Hypot(math.Hypot(a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2]), a[0]*b[1]-a[1]*b[0])
	return math.Atan2(cross, a[0]*b[0]+a[1]*b[1]+a[2]*b[2])
}

// sameBox says whether two shapes are equally long along each axis of their files. A part that
// was tilted is not, so there the turn cannot be a hole that moved.
func sameBox(a, b *extraction.Props) bool {
	if a == nil || b == nil {
		return false
	}
	for i := range 3 {
		if math.Abs((a.BBox[i+3]-a.BBox[i])-(b.BBox[i+3]-b.BBox[i])) > sameLengthMM {
			return false
		}
	}
	return true
}

func diag(p *extraction.Props) float64 {
	if p == nil {
		return 0
	}
	return math.Sqrt(p.Dims[0]*p.Dims[0] + p.Dims[1]*p.Dims[1] + p.Dims[2]*p.Dims[2])
}

// centroidShift: distance between the base part's world centroid (moved by the
// registration) and the head part's world centroid.
func centroidShift(b, h *graph.Assembly, m *match.Result, headDef string, baseWorld, want, eff graph.Mat) float64 {
	var baseDef string
	for bk, hk := range m.DefMap {
		if hk == headDef {
			baseDef = bk
		}
	}
	pb, ph := b.Defs[baseDef], h.Defs[headDef]
	if pb == nil || pb.Props == nil || ph.Props == nil {
		return math.Inf(1)
	}
	apply := func(t graph.Mat, v [3]float64) [3]float64 {
		var o [3]float64
		for r := 0; r < 3; r++ {
			o[r] = t[r*4]*v[0] + t[r*4+1]*v[1] + t[r*4+2]*v[2] + t[r*4+3]
		}
		return o
	}
	reg := want.Mul(baseWorld.RigidInverse())
	cb := apply(reg.Mul(baseWorld), pb.Props.Centroid)
	ch := apply(eff, ph.Props.Centroid)
	return math.Sqrt((cb[0]-ch[0])*(cb[0]-ch[0]) + (cb[1]-ch[1])*(cb[1]-ch[1]) + (cb[2]-ch[2])*(cb[2]-ch[2]))
}

func geometryBOM(b, h *graph.Assembly, m *match.Result) []BOMLine {
	qb, qh := b.Quantities(), h.Quantities()
	type group struct {
		name     string
		base, hd int
	}
	groups := map[string]*group{}
	key := map[string]string{} // base geometry -> group key
	get := func(k, name string) *group {
		if groups[k] == nil {
			groups[k] = &group{name: name}
		}
		return groups[k]
	}
	for _, k := range b.DefKeys() {
		d := b.Defs[k]
		if d.Kind != "part" {
			continue
		}
		gk := d.Geometry
		if hk, ok := m.DefMap[k]; ok {
			gk = h.Defs[hk].Geometry // a changed part's group follows its match
		}
		key[d.Geometry] = gk
		get(gk, d.Name).base += qb[k]
	}
	for _, k := range h.DefKeys() {
		d := h.Defs[k]
		if d.Kind != "part" {
			continue
		}
		g := get(d.Geometry, d.Name)
		g.hd += qh[k]
		g.name = shortest(g.name, d.Name)
	}
	out := []BOMLine{}
	for _, k := range slices.Sorted(maps.Keys(groups)) {
		if g := groups[k]; g.base != g.hd {
			out = append(out, BOMLine{Name: g.name, Kind: "part", BaseQty: g.base, HeadQty: g.hd, Delta: g.hd - g.base})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func shortest(a, b string) string {
	if a == "" || (b != "" && len(b) < len(a)) {
		return b
	}
	return a
}
