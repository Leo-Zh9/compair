// Package graph holds one revision's assembly structure as a DAG of definitions and
// placement edges, and derives occurrences, quantities and content hashes from it.
package graph

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
)

type Mat [16]float64

var Identity = Mat{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}

func (a Mat) Mul(b Mat) Mat {
	var out Mat
	for r := 0; r < 4; r++ {
		for c := 0; c < 4; c++ {
			var s float64
			for k := 0; k < 4; k++ {
				s += a[r*4+k] * b[k*4+c]
			}
			out[r*4+c] = s
		}
	}
	return out
}

func (a Mat) Translation() [3]float64 { return [3]float64{a[3], a[7], a[11]} }

// Inverse of a rigid transform.
func (a Mat) RigidInverse() Mat {
	var out Mat
	for r := 0; r < 3; r++ {
		for c := 0; c < 3; c++ {
			out[r*4+c] = a[c*4+r]
		}
	}
	for r := 0; r < 3; r++ {
		out[r*4+3] = -(out[r*4+0]*a[3] + out[r*4+1]*a[7] + out[r*4+2]*a[11])
	}
	out[15] = 1
	return out
}

// RotationAngle returns the angle in radians between the rotation parts of a and b.
func RotationAngle(a, b Mat) float64 {
	// trace(Ra^T Rb) = 1 + 2 cos(theta) and |Ra - Rb|^2 = 8 sin^2(theta/2). An arc cosine
	// alone would turn rounding in the trace into an angle.
	var tr, d2 float64
	for i := 0; i < 3; i++ {
		for k := 0; k < 3; k++ {
			tr += a[k*4+i] * b[k*4+i]
			d2 += (a[k*4+i] - b[k*4+i]) * (a[k*4+i] - b[k*4+i])
		}
	}
	return 2 * math.Atan2(math.Sqrt(d2/8), math.Sqrt(math.Max(0, 1+tr))/2)
}

func TranslationDistance(a, b Mat) float64 {
	dx, dy, dz := a[3]-b[3], a[7]-b[7], a[11]-b[11]
	return math.Sqrt(dx*dx + dy*dy + dz*dz)
}

// Canonical formats a transform for hashing: 1e-6 mm translation, 1e-9 rotation.
func (a Mat) Canonical() string {
	var sb strings.Builder
	for i, v := range a[:12] {
		prec := 9
		if i%4 == 3 {
			prec = 6
		}
		s := fmt.Sprintf("%.*f", prec, v)
		if strings.Trim(s, "-0.") == "" {
			s = "0"
		}
		sb.WriteString(s)
		sb.WriteByte(',')
	}
	return sb.String()
}

type Edge struct {
	Key       string
	Parent    string
	Child     string
	Name      string
	Transform Mat
}

type Assembly struct {
	Root     string
	Defs     map[string]*extraction.Definition
	Children map[string][]*Edge // parent def -> edges
	Parents  map[string][]*Edge // child def -> edges
	Edges    map[string]*Edge
	order    []string
}

func New(e *extraction.Extraction) (*Assembly, error) {
	if len(e.Roots) != 1 {
		return nil, fmt.Errorf("expected one root shape, file has %d", len(e.Roots))
	}
	a := &Assembly{
		Root:     e.Roots[0],
		Defs:     map[string]*extraction.Definition{},
		Children: map[string][]*Edge{},
		Parents:  map[string][]*Edge{},
		Edges:    map[string]*Edge{},
	}
	for i := range e.Definitions {
		d := &e.Definitions[i]
		a.Defs[d.Key] = d
		a.order = append(a.order, d.Key)
	}
	for _, in := range e.Instances {
		if a.Defs[in.Parent] == nil || a.Defs[in.Child] == nil {
			return nil, fmt.Errorf("instance %s references a missing definition", in.Key)
		}
		ed := &Edge{Key: in.Key, Parent: in.Parent, Child: in.Child, Name: in.Name, Transform: Mat(in.Transform)}
		a.Children[in.Parent] = append(a.Children[in.Parent], ed)
		a.Parents[in.Child] = append(a.Parents[in.Child], ed)
		a.Edges[in.Key] = ed
	}
	if cyc := a.findCycle(); cyc != "" {
		return nil, fmt.Errorf("cyclic assembly relationship through %s", cyc)
	}
	return a, nil
}

func (a *Assembly) DefKeys() []string { return append([]string(nil), a.order...) }

func (a *Assembly) findCycle() string {
	state := map[string]int{}
	var visit func(string) string
	visit = func(k string) string {
		switch state[k] {
		case 1:
			return k
		case 2:
			return ""
		}
		state[k] = 1
		for _, e := range a.Children[k] {
			if c := visit(e.Child); c != "" {
				return c
			}
		}
		state[k] = 2
		return ""
	}
	for _, k := range a.order {
		if c := visit(k); c != "" {
			return c
		}
	}
	return ""
}

// Occurrence is one path from the root to a definition.
type Occurrence struct {
	Path  []string // edge keys from the root
	Def   string
	World Mat
}

func (o Occurrence) ID() string { return strings.Join(o.Path, "/") }

// Occurrences expands the DAG into every root-to-node path. limit guards against
// combinatorial blowup; it returns an error past it.
func (a *Assembly) Occurrences(limit int) ([]Occurrence, error) {
	var out []Occurrence
	var walk func(def string, path []string, world Mat) error
	walk = func(def string, path []string, world Mat) error {
		if len(out) >= limit {
			return fmt.Errorf("more than %d occurrences", limit)
		}
		out = append(out, Occurrence{Path: append([]string(nil), path...), Def: def, World: world})
		for _, e := range a.Children[def] {
			if err := walk(e.Child, append(path, e.Key), world.Mul(e.Transform)); err != nil {
				return err
			}
		}
		return nil
	}
	return out, walk(a.Root, nil, Identity)
}

// Quantities counts how many times each definition occurs under the root.
func (a *Assembly) Quantities() map[string]int {
	memo := map[string]map[string]int{}
	var q func(string) map[string]int
	q = func(def string) map[string]int {
		if m, ok := memo[def]; ok {
			return m
		}
		m := map[string]int{}
		for _, e := range a.Children[def] {
			m[e.Child]++
			for k, v := range q(e.Child) {
				m[k] += v
			}
		}
		memo[def] = m
		return m
	}
	out := map[string]int{a.Root: 1}
	for k, v := range q(a.Root) {
		out[k] += v
	}
	return out
}

// ContentHashes is a Merkle hash per definition: geometry hash for parts, and for
// assemblies the sorted (child hash, placement) list. Names are excluded, so a
// rename leaves it unchanged; any geometry or placement change below a node changes it.
func (a *Assembly) ContentHashes() map[string]string {
	memo := map[string]string{}
	var h func(string) string
	h = func(def string) string {
		if v, ok := memo[def]; ok {
			return v
		}
		d := a.Defs[def]
		var s string
		if d.Kind == "part" {
			s = "part:" + d.Geometry
		} else {
			var items []string
			for _, e := range a.Children[def] {
				items = append(items, h(e.Child)+"@"+e.Transform.Canonical())
			}
			sort.Strings(items)
			s = "asm:" + strings.Join(items, ";")
		}
		sum := sha256.Sum256([]byte(s))
		memo[def] = hex.EncodeToString(sum[:])
		return memo[def]
	}
	for _, k := range a.order {
		h(k)
	}
	return memo
}

// Ancestors returns every definition that contains def, directly or transitively.
func (a *Assembly) Ancestors(def string) []string {
	seen := map[string]bool{}
	var up func(string)
	up = func(k string) {
		for _, e := range a.Parents[k] {
			if !seen[e.Parent] {
				seen[e.Parent] = true
				up(e.Parent)
			}
		}
	}
	up(def)
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// NamePath renders an occurrence as definition names, for reports.
func (a *Assembly) NamePath(o Occurrence) string {
	parts := []string{a.Defs[a.Root].Name}
	for _, k := range o.Path {
		e := a.Edges[k]
		n := e.Name
		if n == "" {
			n = a.Defs[e.Child].Name
		}
		parts = append(parts, n)
	}
	return strings.Join(parts, " / ")
}
