package analysis

import (
	"encoding/json"
	"fmt"
	"sort"
	"time"

	"github.com/Leo-Zh9/compair/services/api/internal/graph"
)

// Cache stores results by key. Implementations count their own queries.
type Cache interface {
	Get(keys []string) (map[string]json.RawMessage, error)
	Put(entries map[string]Entry) error
	Queries() int
}

type Entry struct {
	Type   string
	Algo   string
	Inputs any
	Result any
	Ms     float64
}

// Executor runs geometry work in the worker.
type Executor interface {
	Parts(tasks []PartTask) (map[string]json.RawMessage, error)
	Pairs(tasks []PairTask) (map[string]PairResult, error)
}

type Mode string

const (
	Baseline    Mode = "baseline"    // recompute everything, read nothing from the cache
	Incremental Mode = "incremental" // reuse every result whose key is unchanged
)

type Options struct {
	Mode       Mode
	Exhaustive bool // skip the broad phase (Benchmark C)
	Versions   Versions
	OccLimit   int
	// Previous revision's candidate pairs and occurrence boxes, plus the
	// occurrences that did not change, for incremental candidate generation.
	Prior *Prior
	// Defer returns the missing work in Output.Pending instead of running it. The
	// service hands that to a worker job and plans again when it finishes.
	Defer bool
}

type Pending struct {
	Parts []PartTask `json:"parts"`
	Pairs []PairTask `json:"pairs"`
}

// Prior lets the incremental planner keep earlier candidate pairs between
// occurrences that did not move or change, and run the broad phase only for
// occurrences that did.
type Prior struct {
	Candidates map[[2]string]bool // occurrence id pairs from the earlier analysis
	Unchanged  map[string]bool    // head occurrence ids whose geometry and world placement are unchanged
}

type PairOutcome struct {
	A, B   string // occurrence ids
	DefA   string
	DefB   string
	Key    string
	Result PairResult
}

type Output struct {
	Stats     Stats                      `json:"stats"`
	Pairs     []PairOutcome              `json:"pairs"`
	Parts     map[string]json.RawMessage `json:"-"`
	Summaries map[string]AssemblySummary `json:"summaries"`
	Pending   *Pending                   `json:"pending,omitempty"`
}

func Run(a *graph.Assembly, cache Cache, ex Executor, o Options) (*Output, error) {
	t0 := time.Now()
	if o.OccLimit == 0 {
		o.OccLimit = 200000
	}
	st := Stats{Mode: string(o.Mode)}
	q0 := cache.Queries()
	occs, err := PartOccurrences(a, o.OccLimit)
	if err != nil {
		return nil, err
	}
	st.Occurrences = len(occs)

	var cands []Candidate
	switch {
	case o.Exhaustive:
		cands = Exhaustive(occs)
	case o.Mode == Incremental && o.Prior != nil:
		cands = incrementalCandidates(occs, o.Prior, o.Versions.LinTol)
	default:
		cands = SweepAndPrune(occs, o.Versions.LinTol)
	}
	st.CandidatePairs = len(cands)

	// Units of work, deduplicated by key.
	partTasks := map[string]PartTask{}
	for _, oc := range occs {
		k := PartKey(o.Versions, oc.Geometry)
		partTasks[k] = PartTask{Key: k, Geometry: oc.Geometry}
	}
	pairTasks := map[string]PairTask{}
	pairOf := make([]string, len(cands))
	for i, c := range cands {
		t := PairKey(o.Versions, occs[c.A], occs[c.B])
		pairTasks[t.Key] = t
		pairOf[i] = t.Key
	}
	st.PartUnits, st.DistinctPairKeys = len(partTasks), len(pairTasks)

	keys := make([]string, 0, len(partTasks)+len(pairTasks))
	for k := range partTasks {
		keys = append(keys, k)
	}
	for k := range pairTasks {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	have := map[string]json.RawMessage{}
	if o.Mode == Incremental {
		if have, err = cache.Get(keys); err != nil {
			return nil, err
		}
	}
	st.CacheHits = len(have)
	st.CacheMisses = len(keys) - len(have)
	st.PlanMs = ms(time.Since(t0))

	t1 := time.Now()
	var needParts []PartTask
	for _, k := range sortedKeys(partTasks) {
		if _, ok := have[k]; !ok {
			needParts = append(needParts, partTasks[k])
		}
	}
	var needPairs []PairTask
	for _, k := range sortedKeys(pairTasks) {
		if _, ok := have[k]; !ok {
			needPairs = append(needPairs, pairTasks[k])
		}
	}
	if o.Defer && len(needParts)+len(needPairs) > 0 {
		st.DBQueries = cache.Queries() - q0
		st.TotalMs = ms(time.Since(t0))
		return &Output{Stats: st, Pending: &Pending{Parts: needParts, Pairs: needPairs}}, nil
	}
	fresh := map[string]Entry{}
	if ex == nil {
		// Planning only, after the worker ran: anything still missing is a pair the
		// kernel could not decide (inconclusive results are not cached).
		if len(needParts) > 0 {
			return nil, fmt.Errorf("%d part property results missing", len(needParts))
		}
		for _, t := range needPairs {
			b, _ := json.Marshal(PairResult{State: "inconclusive", Reason: "geometry kernel could not decide"})
			have[t.Key] = b
		}
		needPairs = nil
	}
	if len(needParts) > 0 {
		res, err := ex.Parts(needParts)
		if err != nil {
			return nil, fmt.Errorf("part properties: %w", err)
		}
		for _, t := range needParts {
			r, ok := res[t.Key]
			if !ok {
				return nil, fmt.Errorf("worker returned no result for part %s", t.Geometry)
			}
			have[t.Key] = r
			fresh[t.Key] = Entry{Type: "part_props", Algo: o.Versions.PartProps, Inputs: t, Result: r}
		}
	}
	if len(needPairs) > 0 {
		res, err := ex.Pairs(needPairs)
		if err != nil {
			return nil, fmt.Errorf("interference: %w", err)
		}
		for _, t := range needPairs {
			r, ok := res[t.Key]
			if !ok {
				return nil, fmt.Errorf("worker returned no result for pair %s", t.Key[:12])
			}
			b, _ := json.Marshal(r)
			have[t.Key] = b
			st.BooleanOps += r.BooleanOps
			st.DistanceOps += r.DistanceOps
			if r.State != "inconclusive" {
				fresh[t.Key] = Entry{Type: "interference", Algo: o.Versions.Interference, Inputs: t, Result: r}
			}
		}
	}
	st.PartsComputed, st.PairsComputed = len(needParts), len(needPairs)
	st.ComputeMs = ms(time.Since(t1))

	out := &Output{Parts: map[string]json.RawMessage{}, Summaries: map[string]AssemblySummary{}}
	for i, c := range cands {
		var r PairResult
		if err := json.Unmarshal(have[pairOf[i]], &r); err != nil {
			return nil, err
		}
		out.Pairs = append(out.Pairs, PairOutcome{A: occs[c.A].ID, B: occs[c.B].ID, DefA: occs[c.A].Def,
			DefB: occs[c.B].Def, Key: pairOf[i], Result: r})
	}
	for k, t := range partTasks {
		out.Parts[t.Geometry] = have[k]
	}

	// Assembly summaries, keyed by content hash plus the pair results below.
	summaries, built, reused, err := summarize(a, occs, cands, pairOf, have, cache, o, fresh)
	if err != nil {
		return nil, err
	}
	out.Summaries, st.SummariesBuilt, st.SummariesReused = summaries, built, reused

	if len(fresh) > 0 {
		if err := cache.Put(fresh); err != nil {
			return nil, err
		}
	}
	st.DBQueries = cache.Queries() - q0
	st.TotalMs = ms(time.Since(t0))
	out.Stats = st
	return out, nil
}

func sortedKeys[T any](m map[string]T) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

// incrementalCandidates keeps earlier pairs between unchanged occurrences and runs
// the broad phase only for pairs that involve a changed occurrence.
func incrementalCandidates(occs []Occ, p *Prior, margin float64) []Candidate {
	idx := map[string]int{}
	var changed []int
	for i, o := range occs {
		idx[o.ID] = i
		if !p.Unchanged[o.ID] {
			changed = append(changed, i)
		}
	}
	seen := map[Candidate]bool{}
	var out []Candidate
	addPair := func(i, j int) {
		if i > j {
			i, j = j, i
		}
		c := Candidate{i, j}
		if !seen[c] {
			seen[c] = true
			out = append(out, c)
		}
	}
	for pair := range p.Candidates {
		i, ok1 := idx[pair[0]]
		j, ok2 := idx[pair[1]]
		if ok1 && ok2 && p.Unchanged[pair[0]] && p.Unchanged[pair[1]] {
			addPair(i, j)
		}
	}
	isChanged := map[int]bool{}
	for _, i := range changed {
		isChanged[i] = true
	}
	for _, i := range changed {
		for j := range occs {
			if j == i || (isChanged[j] && j < i) {
				continue
			}
			if overlap(occs[i].Box, occs[j].Box, margin) {
				addPair(i, j)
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

func summarize(a *graph.Assembly, occs []Occ, cands []Candidate, pairOf []string, have map[string]json.RawMessage,
	cache Cache, o Options, fresh map[string]Entry) (map[string]AssemblySummary, int, int, error) {
	hashes := a.ContentHashes()
	// Pairs are attributed to the deepest assembly containing both occurrences:
	// the longest common prefix of their edge paths.
	below := map[string][]string{} // assembly occurrence prefix -> pair keys
	for i, c := range cands {
		p := commonPrefix(occs[c.A].ID, occs[c.B].ID)
		below[p] = append(below[p], pairOf[i])
	}
	type job struct {
		def, key string
		pairs    []string
	}
	var jobs []job
	keys := []string{}
	for _, k := range a.DefKeys() {
		if a.Defs[k].Kind != "assembly" {
			continue
		}
		// Pair keys under every occurrence of this definition are equal by
		// construction (relative placements inside are the same), so use the
		// first occurrence's set.
		var pks []string
		for prefix, ks := range below {
			if defAt(a, prefix) == k {
				pks = append(pks, ks...)
			}
		}
		sort.Strings(pks)
		pks = uniq(pks)
		sk := SummaryKey(hashes[k], pks)
		jobs = append(jobs, job{k, sk, pks})
		keys = append(keys, sk)
	}
	got := map[string]json.RawMessage{}
	var err error
	if o.Mode == Incremental {
		if got, err = cache.Get(keys); err != nil {
			return nil, 0, 0, err
		}
	}
	out := map[string]AssemblySummary{}
	built, reused := 0, 0
	q := a.Quantities()
	_ = q
	for _, j := range jobs {
		if raw, ok := got[j.key]; ok {
			var s AssemblySummary
			if err := json.Unmarshal(raw, &s); err == nil {
				out[j.def] = s
				reused++
				continue
			}
		}
		s := AssemblySummary{Interference: map[string]int{}}
		sub := subQuantities(a, j.def)
		for d, n := range sub {
			if a.Defs[d].Kind != "part" {
				continue
			}
			s.Parts += n
			s.Distinct++
			if p := a.Defs[d].Props; p != nil {
				s.VolumeMM3 += p.Volume * float64(n)
			}
		}
		for _, pk := range j.pairs {
			var r PairResult
			if json.Unmarshal(have[pk], &r) == nil {
				s.Interference[r.State]++
			}
		}
		out[j.def] = s
		fresh[j.key] = Entry{Type: "summary", Algo: SummaryAlgo, Inputs: map[string]any{"content_hash": hashes[j.def]}, Result: s}
		built++
	}
	return out, built, reused, nil
}

func subQuantities(a *graph.Assembly, def string) map[string]int {
	out := map[string]int{}
	var walk func(string, int)
	walk = func(d string, mult int) {
		for _, e := range a.Children[d] {
			out[e.Child] += mult
			walk(e.Child, mult)
		}
	}
	walk(def, 1)
	return out
}

func commonPrefix(a, b string) string {
	pa, pb := splitPath(a), splitPath(b)
	n := 0
	for n < len(pa) && n < len(pb) && pa[n] == pb[n] {
		n++
	}
	return joinPath(pa[:n])
}

func defAt(a *graph.Assembly, prefix string) string {
	d := a.Root
	for _, e := range splitPath(prefix) {
		d = a.Edges[e].Child
	}
	return d
}

func splitPath(p string) []string {
	if p == "" {
		return nil
	}
	var out []string
	start := 0
	for i := 0; i <= len(p); i++ {
		if i == len(p) || p[i] == '/' {
			out = append(out, p[start:i])
			start = i + 1
		}
	}
	return out
}

func joinPath(p []string) string {
	s := ""
	for i, x := range p {
		if i > 0 {
			s += "/"
		}
		s += x
	}
	return s
}

func uniq(s []string) []string {
	var out []string
	for i, x := range s {
		if i == 0 || x != s[i-1] {
			out = append(out, x)
		}
	}
	return out
}
