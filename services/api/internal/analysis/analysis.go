// Package analysis plans and runs per-revision geometry analysis: part properties,
// broad-phase candidate pairs and narrow-phase interference checks.
//
// Every unit of work has a cache key built from all of its inputs. Part properties
// depend on the B-rep alone, so a rename or a move reuses them. A pair check
// depends on both B-reps and their relative placement, so moving a whole
// sub-assembly reuses every check inside it, while moving one part invalidates only
// the pairs that part is in. Assembly summaries depend on the content hash, which
// changes when anything below the assembly changes.
package analysis

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/Leo-Zh9/compair/services/api/internal/graph"
)

type Versions struct {
	PartProps    string `json:"part_props"`
	Interference string `json:"interference"`
	LinTol       float64 `json:"lin_tol"`
	VolTol       float64 `json:"vol_abs_tol"`
}

// Summary algorithm lives in Go.
const SummaryAlgo = "1"

func Key(parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x1f")))
	return hex.EncodeToString(sum[:])
}

type PartTask struct {
	Key      string `json:"key"`
	Geometry string `json:"geometry"`
}

type PairTask struct {
	Key      string      `json:"key"`
	A        string      `json:"a"`
	B        string      `json:"b"`
	Relative [16]float64 `json:"relative"`
}

type PairResult struct {
	State          string  `json:"state"`
	MinDistance    float64 `json:"min_distance_mm"`
	CommonVolume   float64 `json:"common_volume_mm3"`
	Reason         string  `json:"reason,omitempty"`
	BooleanOps     int     `json:"booleans"`
	DistanceOps    int     `json:"distances"`
}

// Occ is a part occurrence with its world box.
type Occ struct {
	ID       string // edge path
	Def      string
	Geometry string
	World    graph.Mat
	Box      [6]float64
}

type Candidate struct {
	A, B int // indexes into occs, A < B
}

// PartOccurrences lists leaf part occurrences with conservative world AABBs.
func PartOccurrences(a *graph.Assembly, limit int) ([]Occ, error) {
	all, err := a.Occurrences(limit)
	if err != nil {
		return nil, err
	}
	var out []Occ
	for _, o := range all {
		d := a.Defs[o.Def]
		// Parts with no faces (empty placeholders some exporters write) have no
		// geometry to check.
		if d.Kind != "part" || d.Props == nil || d.Props.Faces == 0 {
			continue
		}
		out = append(out, Occ{ID: o.ID(), Def: o.Def, Geometry: d.Geometry, World: o.World, Box: worldBox(o.World, d.Props.BBox)})
	}
	return out, nil
}

func worldBox(m graph.Mat, b [6]float64) [6]float64 {
	out := [6]float64{math.Inf(1), math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for i := 0; i < 8; i++ {
		p := [3]float64{b[0], b[1], b[2]}
		if i&1 != 0 {
			p[0] = b[3]
		}
		if i&2 != 0 {
			p[1] = b[4]
		}
		if i&4 != 0 {
			p[2] = b[5]
		}
		for r := 0; r < 3; r++ {
			v := m[r*4]*p[0] + m[r*4+1]*p[1] + m[r*4+2]*p[2] + m[r*4+3]
			out[r] = math.Min(out[r], v)
			out[r+3] = math.Max(out[r+3], v)
		}
	}
	return out
}

func overlap(a, b [6]float64, margin float64) bool {
	for k := 0; k < 3; k++ {
		if a[k] > b[k+3]+margin || b[k] > a[k+3]+margin {
			return false
		}
	}
	return true
}

// Exhaustive returns every pair of occurrences.
func Exhaustive(occs []Occ) []Candidate {
	out := make([]Candidate, 0, len(occs)*(len(occs)-1)/2)
	for i := range occs {
		for j := i + 1; j < len(occs); j++ {
			out = append(out, Candidate{i, j})
		}
	}
	return out
}

// SweepAndPrune returns pairs whose boxes overlap within margin, sorted on x.
func SweepAndPrune(occs []Occ, margin float64) []Candidate {
	idx := make([]int, len(occs))
	for i := range idx {
		idx[i] = i
	}
	sort.Slice(idx, func(i, j int) bool { return occs[idx[i]].Box[0] < occs[idx[j]].Box[0] })
	var out []Candidate
	for ii, i := range idx {
		maxX := occs[i].Box[3] + margin
		for _, j := range idx[ii+1:] {
			if occs[j].Box[0] > maxX {
				break
			}
			if overlap(occs[i].Box, occs[j].Box, margin) {
				a, b := i, j
				if a > b {
					a, b = b, a
				}
				out = append(out, Candidate{a, b})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].A != out[j].A {
			return out[i].A < out[j].A
		}
		return out[i].B < out[j].B
	})
	return out
}

// PairKey orders the two geometries canonically so (a,b) and (b,a) share a key.
func PairKey(v Versions, a, b Occ) PairTask {
	ga, gb, wa, wb := a.Geometry, b.Geometry, a.World, b.World
	if gb < ga || (ga == gb && a.ID > b.ID) {
		ga, gb, wa, wb = gb, ga, wb, wa
	}
	rel := wa.RigidInverse().Mul(wb)
	return PairTask{
		Key: Key("interference", v.Interference, fmt.Sprint(v.LinTol), fmt.Sprint(v.VolTol), ga, gb, rel.Canonical()),
		A:   ga, B: gb, Relative: rel,
	}
}

func PartKey(v Versions, geometry string) string {
	return Key("part_props", v.PartProps, geometry)
}

// AssemblySummary is the per-assembly roll-up: part counts, total volume and the
// interference states found below it.
type AssemblySummary struct {
	Parts        int            `json:"parts"`
	Distinct     int            `json:"distinct_parts"`
	VolumeMM3    float64        `json:"volume_mm3"`
	Interference map[string]int `json:"interference"`
}

func SummaryKey(contentHash string, pairKeys []string) string {
	return Key("summary", SummaryAlgo, contentHash, strings.Join(pairKeys, ","))
}

type Stats struct {
	Mode             string  `json:"mode"`
	Occurrences      int     `json:"occurrences"`
	CandidatePairs   int     `json:"candidate_pairs"`
	DistinctPairKeys int     `json:"distinct_pair_keys"`
	PartUnits        int     `json:"part_units"`
	CacheHits        int     `json:"cache_hits"`
	CacheMisses      int     `json:"cache_misses"`
	PairsComputed    int     `json:"pairs_computed"`
	PartsComputed    int     `json:"parts_computed"`
	BooleanOps       int     `json:"boolean_ops"`
	DistanceOps      int     `json:"distance_ops"`
	SummariesBuilt   int     `json:"summaries_built"`
	SummariesReused  int     `json:"summaries_reused"`
	DBQueries        int     `json:"db_queries"`
	PlanMs           float64 `json:"plan_ms"`
	ComputeMs        float64 `json:"compute_ms"`
	TotalMs          float64 `json:"total_ms"`
}

func ms(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }
