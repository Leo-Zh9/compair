// Package match pairs part definitions and placement edges across two revisions.
//
// Stage 1 takes exact evidence (geometry hash, validated source id, name with its
// assembly context). Stage 2 scores the rest on names, context, descriptors and
// children. Stage 3 assigns one-to-one inside compatible groups and marks a match
// ambiguous when a competing candidate scores within the margin. Ambiguous matches
// are reported for confirmation and never used as if they were certain.
package match

import (
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/Leo-Zh9/compair/services/api/internal/graph"
)

type Options struct {
	Name            string
	SourceIDs       bool // trust STEP product ids
	ValidateIDs     bool // require a second signal before trusting an id
	Names           bool
	Geometry        bool
	Context         bool
	MinScore        float64
	AmbiguityMargin float64
}

var (
	ExactID  = Options{Name: "exact_id", SourceIDs: true, MinScore: 1, AmbiguityMargin: 0}
	NamePath = Options{Name: "name_path", Names: true, Context: true, MinScore: 0.75, AmbiguityMargin: 0.05}
	Geometry = Options{Name: "geometry", Geometry: true, MinScore: 0.5, AmbiguityMargin: 0.02}
	Combined = Options{Name: "combined", SourceIDs: true, ValidateIDs: true, Names: true, Geometry: true,
		Context: true, MinScore: 0.5, AmbiguityMargin: 0.02}
)

func Preset(name string) (Options, error) {
	for _, o := range []Options{ExactID, NamePath, Geometry, Combined} {
		if o.Name == name {
			return o, nil
		}
	}
	return Options{}, fmt.Errorf("unknown matcher %q", name)
}

type Evidence struct {
	Signal string  `json:"signal"`
	Value  float64 `json:"value"`
	Detail string  `json:"detail,omitempty"`
}

type Candidate struct {
	Base  string  `json:"base"`
	Head  string  `json:"head"`
	Score float64 `json:"score"`
}

type DefMatch struct {
	Base       string      `json:"base,omitempty"`
	Head       string      `json:"head,omitempty"`
	Stage      int         `json:"stage"`
	Method     string      `json:"method"`
	Score      float64     `json:"score"`
	Status     string      `json:"status"` // matched | ambiguous | removed | added
	Evidence   []Evidence  `json:"evidence,omitempty"`
	Candidates []Candidate `json:"candidates,omitempty"`
}

type EdgeMatch struct {
	Base     string     `json:"base,omitempty"`
	Head     string     `json:"head,omitempty"`
	Method   string     `json:"method"`
	Status   string     `json:"status"` // matched | ambiguous | removed | added | reparented | unresolved
	Evidence []Evidence `json:"evidence,omitempty"`
}

type Result struct {
	Options Options     `json:"options"`
	Defs    []DefMatch  `json:"definitions"`
	Edges   []EdgeMatch `json:"instances"`
	// base def key -> head def key, certain matches only
	DefMap map[string]string `json:"-"`
}

type matcher struct {
	o         Options
	b, h      *graph.Assembly
	bh, hb    map[string]string // certain def matches
	ambiguous map[string]bool   // def keys (either side) in an ambiguous match
	out       []DefMatch
	qb, qh    map[string]int
	pb, ph    map[string]map[[3]int64]int // def -> world positions of its occurrences
	xb, xh    map[string]box              // world box of each part that is there once
}

const occurrenceLimit = 500000

// positions buckets each definition's occurrence origins on a 0.01 mm grid.
func positions(a *graph.Assembly) map[string]map[[3]int64]int {
	out := map[string]map[[3]int64]int{}
	occ, err := a.Occurrences(occurrenceLimit)
	if err != nil {
		return out
	}
	for _, o := range occ {
		t := o.World.Translation()
		k := [3]int64{int64(math.Round(t[0] * 100)), int64(math.Round(t[1] * 100)), int64(math.Round(t[2] * 100))}
		if out[o.Def] == nil {
			out[o.Def] = map[[3]int64]int{}
		}
		out[o.Def][k]++
	}
	return out
}

type box struct{ lo, hi [3]float64 }

// boxes gives the world box of each part that occurs once. Repeated parts are mostly hardware, where
// another part in the same place is a replacement.
func boxes(a *graph.Assembly) map[string]box {
	out := map[string]box{}
	occ, err := a.Occurrences(occurrenceLimit)
	if err != nil {
		return out
	}
	count := map[string]int{}
	for _, o := range occ {
		count[o.Def]++
	}
	for _, o := range occ {
		p := a.Defs[o.Def].Props
		if p == nil || count[o.Def] > 1 {
			continue
		}
		var x box
		for r := range 3 {
			x.lo[r], x.hi[r] = o.World[r*4+3], o.World[r*4+3]
			for c := range 3 {
				u, v := o.World[r*4+c]*p.BBox[c], o.World[r*4+c]*p.BBox[c+3]
				x.lo[r] += min(u, v)
				x.hi[r] += max(u, v)
			}
		}
		out[o.Def] = x
	}
	return out
}

func (x box) volume() float64 {
	v := 1.0
	for r := range 3 {
		v *= max(0, x.hi[r]-x.lo[r])
	}
	return v
}

// samePlace: the two parts fill nearly the same box and have similar shapes. An exporter can move the
// origin of a part, so the origin alone does not tell. The box alone does not either: a replacement fits
// where the old part was.
func (m *matcher) samePlace(bk, hk string) bool {
	b, inBase := m.xb[bk]
	h, inHead := m.xh[hk]
	if !inBase || !inHead {
		return false
	}
	var both box
	for r := range 3 {
		both.lo[r], both.hi[r] = max(b.lo[r], h.lo[r]), min(b.hi[r], h.hi[r])
	}
	shared := both.volume()
	return shared > 0.9*(b.volume()+h.volume()-shared) && GeometrySimilarity(m.b.Defs[bk], m.h.Defs[hk]) >= 0.5
}

// placementOverlap: share of occurrences that sit at the same world origin, or all of them if the part
// is in the same place with another origin.
func (m *matcher) placementOverlap(bk, hk string) float64 {
	if m.samePlace(bk, hk) {
		return 1
	}
	a, b := m.pb[bk], m.ph[hk]
	na, nb, same := 0, 0, 0
	for _, v := range a {
		na += v
	}
	for k, v := range b {
		nb += v
		same += min(v, a[k])
	}
	if max(na, nb) == 0 {
		return 0
	}
	return float64(same) / float64(max(na, nb))
}

func Match(b, h *graph.Assembly, o Options) *Result {
	m := &matcher{o: o, b: b, h: h, bh: map[string]string{}, hb: map[string]string{},
		ambiguous: map[string]bool{}, out: []DefMatch{}, qb: b.Quantities(), qh: h.Quantities()}
	if o.Geometry {
		m.pb, m.ph = positions(b), positions(h)
		m.xb, m.xh = boxes(b), boxes(h)
	}
	// The two roots are the compared product by definition.
	if b.Defs[b.Root].Kind == h.Defs[h.Root].Kind && (o.Context || o.Geometry) {
		m.accept(b.Root, h.Root, 1, "root", 1, []Evidence{{Signal: "root", Value: 1}})
	}
	m.stage1()
	for pass := 0; pass < 2; pass++ {
		m.stage23("part", pass == 1)
		m.stage23("assembly", pass == 1)
	}
	for _, k := range b.DefKeys() {
		if _, ok := m.bh[k]; !ok && !m.ambiguous[k] {
			m.out = append(m.out, DefMatch{Base: k, Status: "removed", Method: "none"})
		}
	}
	for _, k := range h.DefKeys() {
		if _, ok := m.hb[k]; !ok && !m.ambiguous[k] {
			m.out = append(m.out, DefMatch{Head: k, Status: "added", Method: "none"})
		}
	}
	res := &Result{Options: o, Defs: m.out, DefMap: m.bh}
	res.Edges = matchEdges(b, h, m.bh, m.ambiguous, o)
	return res
}

func (m *matcher) accept(bk, hk string, stage int, method string, score float64, ev []Evidence) {
	m.bh[bk], m.hb[hk] = hk, bk
	m.out = append(m.out, DefMatch{Base: bk, Head: hk, Stage: stage, Method: method, Score: score,
		Status: "matched", Evidence: ev})
}

func (m *matcher) free(a *graph.Assembly, side map[string]string, kind string) []string {
	var out []string
	for _, k := range a.DefKeys() {
		if _, ok := side[k]; ok || m.ambiguous[k] {
			continue
		}
		if a.Defs[k].Kind == kind {
			out = append(out, k)
		}
	}
	return out
}

func uniqueBy(a *graph.Assembly, keys []string, f func(string) string) map[string]string {
	count := map[string]int{}
	first := map[string]string{}
	for _, k := range keys {
		v := f(k)
		if v == "" {
			continue
		}
		count[v]++
		first[v] = k
	}
	out := map[string]string{}
	for v, n := range count {
		if n == 1 {
			out[v] = first[v]
		}
	}
	return out
}

// inOrder lists the values of by in the order of the definitions they belong to. The order of a
// map differs from run to run, and what is matched first helps to match the rest.
func inOrder(a *graph.Assembly, by map[string]string) []string {
	value := map[string]string{}
	for v, k := range by {
		value[k] = v
	}
	var out []string
	for _, k := range a.DefKeys() {
		if v, ok := value[k]; ok {
			out = append(out, v)
		}
	}
	return out
}

func parentNames(a *graph.Assembly, k string) string {
	var names []string
	for _, e := range a.Parents[k] {
		names = append(names, normalizeName(a.Defs[e.Parent].Name))
	}
	sort.Strings(names)
	return strings.Join(names, "|")
}

// shapes gives the hash of every part's geometry, or of every sub-assembly's content.
func shapes(a *graph.Assembly, kind string) map[string]string {
	if kind == "assembly" {
		return a.ContentHashes()
	}
	out := map[string]string{}
	for k, d := range a.Defs {
		out[k] = d.Geometry
	}
	return out
}

func (m *matcher) stage1() {
	for _, kind := range []string{"part", "assembly"} {
		if m.o.Geometry {
			sig := "geometry_hash"
			if kind == "assembly" {
				sig = "content_hash"
			}
			// A shape that several definitions have says which is which together with its places.
			// Exporters number equal parts freely, but a name of its own counts.
			for _, places := range []bool{false, true} {
				key := func(a *graph.Assembly, at map[string]map[[3]int64]int) func(string) string {
					hash := shapes(a, kind)
					return func(k string) string {
						v := hash[k]
						if places && v != "" && len(at[k]) > 0 {
							v += fmt.Sprint(at[k])
							if m.o.Names {
								v += stem(a.Defs[k].Name)
							}
						}
						return v
					}
				}
				hb := uniqueBy(m.b, m.free(m.b, m.bh, kind), key(m.b, m.pb))
				hh := uniqueBy(m.h, m.free(m.h, m.hb, kind), key(m.h, m.ph))
				for _, v := range inOrder(m.b, hb) {
					if hk, ok := hh[v]; ok {
						ev := []Evidence{{Signal: sig, Value: 1, Detail: v[:12]}}
						if places {
							ev = append(ev, Evidence{Signal: "placement", Value: 1})
						}
						m.accept(hb[v], hk, 1, sig, 1, ev)
					}
				}
			}
		}
		if m.o.SourceIDs {
			ib := uniqueBy(m.b, m.free(m.b, m.bh, kind), func(k string) string { return m.b.Defs[k].SourceID })
			ih := uniqueBy(m.h, m.free(m.h, m.hb, kind), func(k string) string { return m.h.Defs[k].SourceID })
			for _, id := range inOrder(m.b, ib) {
				bk := ib[id]
				hk, ok := ih[id]
				if !ok {
					continue
				}
				ev := []Evidence{{Signal: "source_id", Value: 1, Detail: id}}
				if m.o.ValidateIDs {
					second := m.corroborate(bk, hk)
					if second == nil {
						continue // an id alone is not trusted; stage 2 scores it
					}
					ev = append(ev, *second)
				}
				m.accept(bk, hk, 1, "source_id", 1, ev)
			}
		}
		if m.o.Names {
			key := func(a *graph.Assembly) func(string) string {
				return func(k string) string {
					n := a.Defs[k].Name
					if IsGeneric(n) {
						return ""
					}
					if m.o.Context {
						return normalizeName(n) + "@" + parentNames(a, k)
					}
					return normalizeName(n)
				}
			}
			nb := uniqueBy(m.b, m.free(m.b, m.bh, kind), key(m.b))
			nh := uniqueBy(m.h, m.free(m.h, m.hb, kind), key(m.h))
			for _, v := range inOrder(m.b, nb) {
				bk := nb[v]
				if hk, ok := nh[v]; ok {
					m.accept(bk, hk, 1, "name_path", 1, []Evidence{{Signal: "name_path", Value: 1, Detail: v}})
				}
			}
		}
	}
}

// corroborate looks for a second, independent signal behind a source-id match.
func (m *matcher) corroborate(bk, hk string) *Evidence {
	db, dh := m.b.Defs[bk], m.h.Defs[hk]
	if db.Kind != dh.Kind {
		return nil
	}
	if s := NameSimilarity(db.Name, dh.Name); s >= 0.8 {
		return &Evidence{Signal: "name", Value: s}
	}
	if db.Kind == "part" {
		if s := GeometrySimilarity(db, dh); s >= 0.6 {
			return &Evidence{Signal: "geometry_descriptors", Value: s}
		}
	} else if s := m.childOverlap(bk, hk); s >= 0.5 {
		return &Evidence{Signal: "children", Value: s}
	}
	return nil
}

// childOverlap: multiset Jaccard of children, comparing base children through the
// current certain matches.
func (m *matcher) childOverlap(bk, hk string) float64 {
	cb := map[string]int{}
	for _, e := range m.b.Children[bk] {
		if t, ok := m.bh[e.Child]; ok {
			cb[t]++
		} else {
			cb["?b:"+e.Child]++
		}
	}
	ch := map[string]int{}
	for _, e := range m.h.Children[hk] {
		ch[e.Child]++
	}
	inter, union := 0, 0
	for k, v := range cb {
		inter += min(v, ch[k])
		union += max(v, ch[k])
	}
	for k, v := range ch {
		if _, ok := cb[k]; !ok {
			union += v
		}
	}
	if union == 0 {
		return 0
	}
	return float64(inter) / float64(union)
}

// parentOverlap: share of base parents whose match is a head parent.
func (m *matcher) parentOverlap(bk, hk string) (float64, bool) {
	pb := map[string]bool{}
	for _, e := range m.b.Parents[bk] {
		if t, ok := m.bh[e.Parent]; ok {
			pb[t] = true
		}
	}
	ph := map[string]bool{}
	for _, e := range m.h.Parents[hk] {
		ph[e.Parent] = true
	}
	if len(pb) == 0 || len(ph) == 0 {
		return 0, false
	}
	inter := 0
	for k := range pb {
		if ph[k] {
			inter++
		}
	}
	return float64(inter) / float64(len(pb)+len(ph)-inter), true
}

func (m *matcher) score(bk, hk string) (float64, []Evidence) {
	db, dh := m.b.Defs[bk], m.h.Defs[hk]
	var s, w float64
	var ev []Evidence
	add := func(sig string, v, weight float64) {
		s += v * weight
		w += weight
		ev = append(ev, Evidence{Signal: sig, Value: math.Round(v*1000) / 1000})
	}
	if m.o.Names && !IsGeneric(db.Name) && !IsGeneric(dh.Name) {
		add("name", NameSimilarity(db.Name, dh.Name), 1)
	}
	if m.o.SourceIDs && db.SourceID != "" && dh.SourceID != "" && !IsGeneric(db.SourceID) {
		v := 0.0
		if db.SourceID == dh.SourceID {
			v = 1
		}
		add("source_id", v, 0.5)
	}
	if m.o.Geometry {
		if db.Kind == "part" {
			add("geometry_descriptors", GeometrySimilarity(db, dh), 2)
		} else {
			add("children", m.childOverlap(bk, hk), 2)
		}
	}
	if m.o.Context {
		if v, ok := m.parentOverlap(bk, hk); ok {
			add("parents", v, 1)
		}
		qb, qh := m.qb[bk], m.qh[hk]
		add("quantity", 1-rel(float64(qb), float64(qh)), 0.25)
		if m.o.Geometry {
			add("placement", m.placementOverlap(bk, hk), 1.5)
		}
	}
	if w == 0 {
		return 0, ev
	}
	return s / w, ev
}

func (m *matcher) stage23(kind string, final bool) {
	rows := m.free(m.b, m.bh, kind)
	cols := m.free(m.h, m.hb, kind)
	if len(rows) == 0 || len(cols) == 0 {
		return
	}
	score := make([][]float64, len(rows))
	evid := make([][][]Evidence, len(rows))
	for i, bk := range rows {
		score[i] = make([]float64, len(cols))
		evid[i] = make([][]Evidence, len(cols))
		for j, hk := range cols {
			score[i][j], evid[i][j] = m.score(bk, hk)
		}
	}
	got := assign(score, m.o.MinScore)
	for i, j := range got {
		if j < 0 {
			continue
		}
		s := score[i][j]
		var rivals []Candidate
		for k := range cols {
			if k != j && score[i][k] >= m.o.MinScore && score[i][k] >= s-m.o.AmbiguityMargin {
				rivals = append(rivals, Candidate{Base: rows[i], Head: cols[k], Score: score[i][k]})
			}
		}
		for k := range rows {
			if k != i && score[k][j] >= m.o.MinScore && score[k][j] >= s-m.o.AmbiguityMargin {
				rivals = append(rivals, Candidate{Base: rows[k], Head: cols[j], Score: score[k][j]})
			}
		}
		if len(rivals) > 0 {
			if !final {
				continue // a later pass may have more context
			}
			m.ambiguous[rows[i]], m.ambiguous[cols[j]] = true, true
			for _, r := range rivals {
				m.ambiguous[r.Base], m.ambiguous[r.Head] = true, true
			}
			m.out = append(m.out, DefMatch{Base: rows[i], Head: cols[j], Stage: 3, Method: "scored", Score: s,
				Status: "ambiguous", Evidence: evid[i][j],
				Candidates: append([]Candidate{{Base: rows[i], Head: cols[j], Score: s}}, rivals...)})
			continue
		}
		if !final && s < 0.9 {
			continue // weak matches wait for the pass with more context
		}
		m.accept(rows[i], cols[j], 2, "scored", s, evid[i][j])
	}
}
