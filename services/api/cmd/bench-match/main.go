// bench-match runs Benchmark A (docs/evaluation.md) over the controlled fixtures.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/Leo-Zh9/compair/services/api/internal/diff"
	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
	"github.com/Leo-Zh9/compair/services/api/internal/geomexec"
	"github.com/Leo-Zh9/compair/services/api/internal/graph"
	"github.com/Leo-Zh9/compair/services/api/internal/match"
)

type ids struct {
	Definitions map[string]string `json:"definitions"`
	Instances   map[string]string `json:"instances"`
}

type truth struct {
	Pair      string `json:"pair"`
	Difficult bool   `json:"difficult"`
	Identity  struct {
		Base ids `json:"base"`
		Head ids `json:"head"`
	} `json:"identity"`
	Expected []struct {
		Category string `json:"category"`
		Target   string `json:"target"`
	} `json:"expected"`
}

type score struct {
	Correct, Incorrect, Truth, Unresolved int
	Wrong                                 []string `json:",omitempty"`
}

func (s *score) add(o score) {
	s.Correct += o.Correct
	s.Incorrect += o.Incorrect
	s.Truth += o.Truth
	s.Unresolved += o.Unresolved
	s.Wrong = append(s.Wrong, o.Wrong...)
}

type changeScore struct {
	TP, FP, FN int
	FPs, FNs   []string `json:",omitempty"`
}

type pairResult struct {
	Pair       string      `json:"pair"`
	Difficult  bool        `json:"difficult"`
	Matcher    string      `json:"matcher"`
	Defs       score       `json:"definitions"`
	Instances  score       `json:"instances"`
	Changes    changeScore `json:"changes"`
	MatchMsP50 float64     `json:"match_ms_p50"`
}

func main() {
	dir := flag.String("fixtures", "fixtures/controlled", "controlled fixture directory")
	out := flag.String("out", "results/benchmark-a", "results directory")
	runs := flag.Int("runs", 5, "timing repetitions per pair")
	flag.Parse()

	g := geomexec.New()
	pairs, _ := filepath.Glob(filepath.Join(*dir, "*", "truth.json"))
	sort.Strings(pairs)
	var results []pairResult
	for _, tp := range pairs {
		var t truth
		b, _ := os.ReadFile(tp)
		if err := json.Unmarshal(b, &t); err != nil {
			fail(err)
		}
		pd := filepath.Dir(tp)
		eb, db, err := g.Extract(filepath.Join(pd, "base.step"))
		if err != nil {
			fail(err)
		}
		eh, dh, err := g.Extract(filepath.Join(pd, "head.step"))
		if err != nil {
			fail(err)
		}
		eq := geomexec.Equivalence{R: g, GeomDirs: []string{filepath.Join(db, "geom"), filepath.Join(dh, "geom")}}
		for _, opts := range []match.Options{match.ExactID, match.NamePath, match.Geometry, match.Combined} {
			results = append(results, evaluate(t, eb, eh, opts, eq, *runs))
		}
		fmt.Fprintf(os.Stderr, "%s done\n", t.Pair)
	}
	write(*out, results)
}

func evaluate(t truth, eb, eh *extraction.Extraction, o match.Options, eq diff.Equivalence, runs int) pairResult {
	ab, err := graph.New(eb)
	if err != nil {
		fail(err)
	}
	ah, err := graph.New(eh)
	if err != nil {
		fail(err)
	}
	var times []float64
	var m *match.Result
	for i := 0; i < runs; i++ {
		t0 := time.Now()
		m = match.Match(ab, ah, o)
		times = append(times, float64(time.Since(t0).Microseconds())/1000)
	}
	sort.Float64s(times)
	r := pairResult{Pair: t.Pair, Difficult: t.Difficult, Matcher: o.Name, MatchMsP50: times[len(times)/2]}

	defID := func(a *graph.Assembly, side ids, k string) string { return side.Definitions[a.Defs[k].Name] }
	edgeID := func(a *graph.Assembly, side ids, k string) string {
		e := a.Edges[k]
		return side.Instances[a.Defs[e.Parent].Name+"/"+e.Name]
	}
	r.Defs = scoreLevel(t.Identity.Base.Definitions, t.Identity.Head.Definitions, m.Defs, func(dm match.DefMatch) (string, string, string) {
		var bi, hi string
		if dm.Base != "" {
			bi = defID(ab, t.Identity.Base, dm.Base)
		}
		if dm.Head != "" {
			hi = defID(ah, t.Identity.Head, dm.Head)
		}
		return bi, hi, dm.Status
	})
	edges := make([]match.DefMatch, 0, len(m.Edges))
	for _, em := range m.Edges {
		st := em.Status
		if st == "reparented" {
			st = "matched"
		}
		edges = append(edges, match.DefMatch{Base: em.Base, Head: em.Head, Status: st})
	}
	r.Instances = scoreLevel(t.Identity.Base.Instances, t.Identity.Head.Instances, edges, func(dm match.DefMatch) (string, string, string) {
		var bi, hi string
		if dm.Base != "" {
			bi = edgeID(ab, t.Identity.Base, dm.Base)
		}
		if dm.Head != "" {
			hi = edgeID(ah, t.Identity.Head, dm.Head)
		}
		return bi, hi, dm.Status
	})

	rep, err := diff.Compute(ab, ah, m, eq)
	if err != nil {
		fail(err)
	}
	got := map[string]bool{}
	for _, c := range rep.Changes {
		var id string
		if c.Level == "definition" {
			if c.Head != "" {
				id = "def:" + defID(ah, t.Identity.Head, c.Head)
			} else {
				id = "def:" + defID(ab, t.Identity.Base, c.Base)
			}
		} else {
			if c.Head != "" {
				id = "inst:" + edgeID(ah, t.Identity.Head, c.Head)
			} else {
				id = "inst:" + edgeID(ab, t.Identity.Base, c.Base)
			}
		}
		got[c.Category+" "+id] = true
	}
	want := map[string]bool{}
	for _, e := range t.Expected {
		want[e.Category+" "+e.Target] = true
	}
	for k := range got {
		if want[k] {
			r.Changes.TP++
		} else {
			r.Changes.FP++
			r.Changes.FPs = append(r.Changes.FPs, k)
		}
	}
	for k := range want {
		if !got[k] {
			r.Changes.FN++
			r.Changes.FNs = append(r.Changes.FNs, k)
		}
	}
	sort.Strings(r.Changes.FPs)
	sort.Strings(r.Changes.FNs)
	return r
}

// scoreLevel compares predicted pairs with stable ids.
func scoreLevel(base, head map[string]string, preds []match.DefMatch, idOf func(match.DefMatch) (string, string, string)) score {
	var s score
	inHead := map[string]bool{}
	for _, v := range head {
		inHead[v] = true
	}
	truthPairs := map[string]bool{}
	for _, v := range base {
		if inHead[v] {
			truthPairs[v] = true
		}
	}
	s.Truth = len(truthPairs)
	unresolved := map[string]bool{}
	for _, p := range preds {
		bi, hi, st := idOf(p)
		switch st {
		case "matched":
			if bi != "" && bi == hi {
				s.Correct++
			} else {
				s.Incorrect++
				s.Wrong = append(s.Wrong, bi+" -> "+hi)
			}
		case "ambiguous", "unresolved":
			for _, x := range []string{bi, hi} {
				if truthPairs[x] {
					unresolved[x] = true
				}
			}
		}
	}
	s.Unresolved = len(unresolved)
	return s
}

func write(dir string, rs []pairResult) {
	os.MkdirAll(dir, 0o755)
	stamp := time.Now().UTC().Format("20060102T150405Z")
	env := map[string]any{
		"go": runtime.Version(), "goos": runtime.GOOS, "goarch": runtime.GOARCH, "cpus": runtime.NumCPU(),
		"timestamp": stamp,
	}
	raw := map[string]any{"environment": env, "results": rs}
	b, _ := json.MarshalIndent(raw, "", " ")
	os.WriteFile(filepath.Join(dir, "raw-"+stamp+".json"), b, 0o644)

	var sb strings.Builder
	for _, difficult := range []bool{false, true} {
		label := "standard set (c*)"
		if difficult {
			label = "difficult set (d*)"
		}
		fmt.Fprintf(&sb, "\n### %s\n\n", label)
		fmt.Fprintln(&sb, "| Matcher | Level | Truth pairs | Correct | Incorrect | Unresolved | Precision | Recall | Change P | Change R | Match ms (p50, summed) |")
		fmt.Fprintln(&sb, "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
		for _, name := range []string{"exact_id", "name_path", "geometry", "combined"} {
			var d, in score
			var ch changeScore
			var ms float64
			for _, r := range rs {
				if r.Matcher != name || r.Difficult != difficult {
					continue
				}
				d.add(r.Defs)
				in.add(r.Instances)
				ch.TP += r.Changes.TP
				ch.FP += r.Changes.FP
				ch.FN += r.Changes.FN
				ms += r.MatchMsP50
			}
			cp, cr := ratio(ch.TP, ch.TP+ch.FP), ratio(ch.TP, ch.TP+ch.FN)
			for _, lv := range []struct {
				n string
				s score
			}{{"definitions", d}, {"instances", in}} {
				fmt.Fprintf(&sb, "| %s | %s | %d | %d | %d | %d | %s | %s | %s | %s | %.2f |\n", name, lv.n, lv.s.Truth,
					lv.s.Correct, lv.s.Incorrect, lv.s.Unresolved, ratio(lv.s.Correct, lv.s.Correct+lv.s.Incorrect),
					ratio(lv.s.Correct, lv.s.Truth), cp, cr, ms)
			}
		}
	}
	os.WriteFile(filepath.Join(dir, "summary-"+stamp+".md"), []byte(sb.String()), 0o644)
	fmt.Print(sb.String())
}

func ratio(a, b int) string {
	if b == 0 {
		return "n/a"
	}
	return fmt.Sprintf("%.3f", float64(a)/float64(b))
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "bench-match:", err)
	os.Exit(1)
}
