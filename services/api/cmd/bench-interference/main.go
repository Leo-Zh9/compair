// bench-interference runs Benchmark C (docs/evaluation.md).
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/Leo-Zh9/compair/services/api/internal/analysis"
	"github.com/Leo-Zh9/compair/services/api/internal/geomexec"
	"github.com/Leo-Zh9/compair/services/api/internal/graph"
	"github.com/Leo-Zh9/compair/services/api/internal/match"
	"github.com/Leo-Zh9/compair/services/api/internal/report"
)

type row struct {
	Workload    string         `json:"workload"`
	Method      string         `json:"method"`
	Trial       int            `json:"trial"`
	Candidates  int            `json:"candidate_pairs"`
	KernelOps   int            `json:"kernel_ops"`
	NarrowMs    float64        `json:"narrow_ms"`
	TotalMs     float64        `json:"total_ms"`
	States      map[string]int `json:"states"`
	Inconclusive int           `json:"inconclusive"`
	Missed      int            `json:"missed_intersections"`
	MissedPairs []string       `json:"missed_pairs,omitempty"`
}

type workload struct {
	name, base, head string // base empty: no incremental method
}

func main() {
	out := flag.String("out", "results/benchmark-c", "results directory")
	trials := flag.Int("trials", 3, "trials")
	flag.Parse()
	g := geomexec.New()
	v, err := g.Versions()
	check(err)
	wls := []workload{
		{"designed-cases", "", "fixtures/interference/cases.step"},
		{"gantry-c14", "fixtures/controlled/c14_interference/base.step", "fixtures/controlled/c14_interference/head.step"},
		{"rack-S", "", ".data/workloads/S/base.step"},
		{"rack-M", "", ".data/workloads/M/base.step"},
		{"rack-L", "", ".data/workloads/L/base.step"},
		{"rack-M-geom-5", ".data/workloads/M/base.step", ".data/workloads/M/geom-5.step"},
	}
	var rows []row
	checks := map[string]any{}
	for _, w := range wls {
		eh, dh, err := g.Extract(w.head)
		check(err)
		ah, err := graph.New(eh)
		check(err)
		dirs := []string{filepath.Join(dh, "geom")}
		var ab *graph.Assembly
		if w.base != "" {
			eb, db, err := g.Extract(w.base)
			check(err)
			ab, err = graph.New(eb)
			check(err)
			dirs = append(dirs, filepath.Join(db, "geom"))
		}
		ex := geomexec.Executor{R: g, GeomDirs: dirs}
		var exhaustive *analysis.Output
		for t := 1; t <= *trials; t++ {
			// Each method starts from an empty cache so every candidate is computed.
			run := func(method string, o analysis.Options) *analysis.Output {
				o.Versions, o.Mode = v, analysis.Baseline
				t0 := time.Now()
				res, err := analysis.Run(ah, analysis.NewMemoryCache(), ex, o)
				check(err)
				r := row{Workload: w.name, Method: method, Trial: t, Candidates: res.Stats.CandidatePairs,
					KernelOps: res.Stats.BooleanOps + res.Stats.DistanceOps, NarrowMs: res.Stats.ComputeMs,
					TotalMs: float64(time.Since(t0).Microseconds()) / 1000, States: map[string]int{}}
				for _, p := range res.Pairs {
					r.States[p.Result.State]++
				}
				r.Inconclusive = r.States["inconclusive"]
				if exhaustive != nil {
					have := map[string]bool{}
					for _, p := range res.Pairs {
						have[p.A+"|"+p.B] = true
					}
					for _, p := range exhaustive.Pairs {
						if (p.Result.State == "contact" || p.Result.State == "interference") && !have[p.A+"|"+p.B] {
							r.Missed++
							r.MissedPairs = append(r.MissedPairs, p.A+"|"+p.B)
						}
					}
				}
				rows = append(rows, r)
				fmt.Fprintf(os.Stderr, "%s %s t%d cands=%d ops=%d %.0fms\n", w.name, method, t, r.Candidates, r.KernelOps, r.TotalMs)
				return res
			}
			if w.name == "rack-L" {
				// Not run: 1,249 occurrences give 779,376 pairs (docs/evaluation.md).
				exhaustive = nil
			} else {
				exhaustive = run("exhaustive", analysis.Options{Exhaustive: true})
			}
			run("broad", analysis.Options{})
			if ab != nil {
				prev, err := analysis.Run(ab, analysis.NewMemoryCache(), ex, analysis.Options{Mode: analysis.Baseline, Versions: v})
				check(err)
				prior, err := analysis.PriorFrom(ab, ah, match.Match(ab, ah, match.Combined), prev, 200000)
				check(err)
				o := analysis.Options{Prior: prior}
				o.Versions, o.Mode = v, analysis.Incremental
				// Incremental candidates, computed without the cache so the narrow
				// phase cost is comparable; the method is about which pairs are checked.
				res, err := analysis.Run(ah, analysis.NewMemoryCache(), ex, o)
				check(err)
				r := row{Workload: w.name, Method: "incremental", Trial: t, Candidates: res.Stats.CandidatePairs,
					KernelOps: res.Stats.BooleanOps + res.Stats.DistanceOps, NarrowMs: res.Stats.ComputeMs,
					TotalMs: res.Stats.TotalMs, States: map[string]int{}}
				have := map[string]bool{}
				for _, p := range res.Pairs {
					r.States[p.Result.State]++
					have[p.A+"|"+p.B] = true
				}
				for _, p := range exhaustive.Pairs {
					if (p.Result.State == "contact" || p.Result.State == "interference") && !have[p.A+"|"+p.B] {
						r.Missed++
						r.MissedPairs = append(r.MissedPairs, p.A+"|"+p.B)
					}
				}
				rows = append(rows, r)
			}
		}
		switch w.name {
		case "designed-cases":
			checks["designed_cases"] = designed(ah, exhaustive)
		case "gantry-c14":
			checks["freecad_gantry_c14"] = freecad(ah, exhaustive)
		}
	}
	write(*out, rows, checks, v)
}

func designed(a *graph.Assembly, out *analysis.Output) any {
	var truth struct {
		Cases []struct {
			Case, A, B, State string
			Vol               float64 `json:"common_volume_mm3"`
		} `json:"cases"`
	}
	b, err := os.ReadFile("fixtures/interference/truth.json")
	check(err)
	check(json.Unmarshal(b, &truth))
	got := map[string]analysis.PairResult{}
	for _, p := range out.Pairs {
		got[report.OccName(a, p.A)+"|"+report.OccName(a, p.B)] = p.Result
	}
	type res struct {
		Case, Want, Got string
		WantVol, GotVol float64
		OK              bool
	}
	var rs []res
	ok := 0
	for _, c := range truth.Cases {
		r, found := got[c.A+"|"+c.B]
		if !found {
			r, found = got[c.B+"|"+c.A]
		}
		x := res{Case: c.Case, Want: c.State, Got: r.State, WantVol: c.Vol, GotVol: r.CommonVolume}
		x.OK = found && r.State == c.State && (c.Vol == 0 || math.Abs(r.CommonVolume-c.Vol) <= 1e-6*c.Vol)
		if x.OK {
			ok++
		}
		rs = append(rs, x)
	}
	return map[string]any{"cases": len(rs), "correct": ok, "results": rs}
}

func freecad(a *graph.Assembly, out *analysis.Output) any {
	var fc struct {
		NonClear []struct {
			A, B, State string
			Vol         float64 `json:"common_volume_mm3"`
		} `json:"non_clear"`
	}
	b, err := os.ReadFile("results/benchmark-c/freecad-gantry-c14.json")
	check(err)
	check(json.Unmarshal(b, &fc))
	ours := map[string]analysis.PairResult{}
	for _, p := range out.Pairs {
		if p.Result.State == "clear" {
			continue
		}
		na, nb := report.OccName(a, p.A), report.OccName(a, p.B)
		if nb < na {
			na, nb = nb, na
		}
		ours[na+"|"+nb] = p.Result
	}
	agree, disagree := 0, []string{}
	seen := map[string]bool{}
	for _, x := range fc.NonClear {
		na, nb := x.A, x.B
		if nb < na {
			na, nb = nb, na
		}
		k := na + "|" + nb
		seen[k] = true
		r, ok := ours[k]
		if ok && r.State == x.State && math.Abs(r.CommonVolume-x.Vol) <= 1e-6*math.Max(1, x.Vol) {
			agree++
		} else {
			disagree = append(disagree, fmt.Sprintf("%s: freecad %s %.6g, compair %s %.6g", k, x.State, x.Vol, r.State, r.CommonVolume))
		}
	}
	for k, r := range ours {
		if !seen[k] {
			disagree = append(disagree, fmt.Sprintf("%s: compair %s, freecad clear", k, r.State))
		}
	}
	sort.Strings(disagree)
	return map[string]any{"freecad_non_clear": len(fc.NonClear), "compair_non_clear": len(ours), "agree": agree, "disagree": disagree}
}

func write(dir string, rows []row, checks map[string]any, v analysis.Versions) {
	os.MkdirAll(dir, 0o755)
	stamp := time.Now().UTC().Format("20060102T150405Z")
	raw := map[string]any{"environment": map[string]any{"go": runtime.Version(), "goos": runtime.GOOS, "goarch": runtime.GOARCH,
		"cpus": runtime.NumCPU(), "versions": v, "timestamp": stamp}, "rows": rows, "checks": checks}
	b, _ := json.MarshalIndent(raw, "", " ")
	check(os.WriteFile(filepath.Join(dir, "raw-"+stamp+".json"), b, 0o644))
	var sb strings.Builder
	fmt.Fprintln(&sb, "| Workload | Method | Candidate pairs | Kernel ops | Narrow ms (median) | Interference | Contact | Inconclusive | Missed |")
	fmt.Fprintln(&sb, "|---|---|---:|---:|---:|---:|---:|---:|---:|")
	type key struct{ w, m string }
	var order []key
	group := map[key][]row{}
	for _, r := range rows {
		k := key{r.Workload, r.Method}
		if group[k] == nil {
			order = append(order, k)
		}
		group[k] = append(group[k], r)
	}
	for _, k := range order {
		g := group[k]
		ms := make([]float64, len(g))
		for i, r := range g {
			ms[i] = r.NarrowMs
		}
		sort.Float64s(ms)
		r := g[0]
		fmt.Fprintf(&sb, "| %s | %s | %d | %d | %.0f | %d | %d | %d | %d |\n", k.w, k.m, r.Candidates, r.KernelOps, ms[len(ms)/2],
			r.States["interference"], r.States["contact"], r.Inconclusive, r.Missed)
	}
	cb, _ := json.MarshalIndent(checks, "", " ")
	sb.WriteString("\n```json\n" + string(cb) + "\n```\n")
	check(os.WriteFile(filepath.Join(dir, "summary-"+stamp+".md"), []byte(sb.String()), 0o644))
	fmt.Print(sb.String())
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "bench-interference:", err)
		os.Exit(1)
	}
}
