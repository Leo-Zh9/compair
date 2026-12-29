// bench-incremental runs Benchmark B (docs/evaluation.md).
package main

import (
	"context"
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

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/Leo-Zh9/compair/services/api/internal/analysis"
	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
	"github.com/Leo-Zh9/compair/services/api/internal/geomexec"
	"github.com/Leo-Zh9/compair/services/api/internal/graph"
	"github.com/Leo-Zh9/compair/services/api/internal/match"
)

type run struct {
	Workload  string         `json:"workload"`
	Head      string         `json:"head"`
	Path      string         `json:"path"`
	Trial     int            `json:"trial"`
	Stats     analysis.Stats `json:"stats"`
	MatchMs   float64        `json:"match_ms"`
	WallMs    float64        `json:"wall_ms"`
	MaxRSS    int64          `json:"worker_max_rss_bytes"`
	Agreement *agreement     `json:"agreement,omitempty"`
}

type agreement struct {
	Pairs      int      `json:"pairs"`
	Mismatches int      `json:"mismatches"`
	Examples   []string `json:"examples,omitempty"`
}

func main() {
	dir := flag.String("workloads", ".data/workloads", "workload directory")
	out := flag.String("out", "results/benchmark-b", "results directory")
	trials := flag.Int("trials", 3, "trials per path")
	only := flag.String("only", "", "comma-separated workloads")
	flag.Parse()
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	check(err)
	g := geomexec.New()
	v, err := g.Versions()
	check(err)

	var manifest struct {
		Workloads map[string]struct {
			Heads map[string]any `json:"heads"`
		} `json:"workloads"`
	}
	b, err := os.ReadFile(filepath.Join(*dir, "manifest.json"))
	check(err)
	check(json.Unmarshal(b, &manifest))
	names := make([]string, 0)
	for n := range manifest.Workloads {
		if *only == "" || strings.Contains(","+*only+",", ","+n+",") {
			names = append(names, n)
		}
	}
	sort.Strings(names)
	var runs []run
	for _, w := range names {
		wd := filepath.Join(*dir, w)
		eb, db, err := g.Extract(filepath.Join(wd, "base.step"))
		check(err)
		ab, err := graph.New(eb)
		check(err)
		heads := make([]string, 0)
		for h := range manifest.Workloads[w].Heads {
			heads = append(heads, h)
		}
		sort.Strings(heads)
		for _, h := range heads {
			eh, dh, err := g.Extract(filepath.Join(wd, h+".step"))
			check(err)
			ah, err := graph.New(eh)
			check(err)
			ex := geomexec.Executor{R: g, GeomDirs: []string{filepath.Join(db, "geom"), filepath.Join(dh, "geom")}}
			for t := 1; t <= *trials; t++ {
				rs := trial(ctx, pool, g, ex, v, w, h, t, ab, ah, eb, eh)
				runs = append(runs, rs...)
				for _, r := range rs {
					fmt.Fprintf(os.Stderr, "%s %s %s t%d %.0f ms pairs=%d hits=%d\n", w, h, r.Path, t, r.WallMs, r.Stats.PairsComputed, r.Stats.CacheHits)
				}
			}
		}
	}
	write(*out, runs, v)
}

func reset(ctx context.Context, pool *pgxpool.Pool) {
	_, err := pool.Exec(ctx, `truncate analysis_results cascade`)
	check(err)
}

func trial(ctx context.Context, pool *pgxpool.Pool, g *geomexec.Runner, ex geomexec.Executor, v analysis.Versions,
	w, h string, t int, ab, ah *graph.Assembly, eb, eh *extraction.Extraction) []run {
	var out []run
	timed := func(path string, f func() (*analysis.Output, float64)) *analysis.Output {
		g.MaxRSS = 0
		t0 := time.Now()
		o, matchMs := f()
		out = append(out, run{Workload: w, Head: h, Path: path, Trial: t, Stats: o.Stats, MatchMs: matchMs,
			WallMs: float64(time.Since(t0).Microseconds()) / 1000, MaxRSS: g.MaxRSS})
		return o
	}

	reset(ctx, pool)
	base := timed("baseline", func() (*analysis.Output, float64) {
		o, err := analysis.Run(ah, &analysis.PGCache{Pool: pool}, ex, analysis.Options{Mode: analysis.Baseline, Versions: v})
		check(err)
		return o, 0
	})

	reset(ctx, pool)
	cold := timed("incremental_first_run", func() (*analysis.Output, float64) {
		o, err := analysis.Run(ah, &analysis.PGCache{Pool: pool}, ex, analysis.Options{Mode: analysis.Incremental, Versions: v})
		check(err)
		return o, 0
	})
	out[len(out)-1].Agreement = agree(base, cold)

	reset(ctx, pool)
	prev, err := analysis.Run(ab, &analysis.PGCache{Pool: pool}, ex, analysis.Options{Mode: analysis.Baseline, Versions: v})
	check(err)
	warm := timed("incremental_warm", func() (*analysis.Output, float64) {
		t0 := time.Now()
		m := match.Match(ab, ah, match.Combined)
		prior, err := analysis.PriorFrom(ab, ah, m, prev, 200000)
		check(err)
		mm := float64(time.Since(t0).Microseconds()) / 1000
		o, err := analysis.Run(ah, &analysis.PGCache{Pool: pool}, ex, analysis.Options{Mode: analysis.Incremental, Versions: v, Prior: prior})
		check(err)
		return o, mm
	})
	out[len(out)-1].Agreement = agree(base, warm)
	return out
}

func agree(a, b *analysis.Output) *agreement {
	key := func(p analysis.PairOutcome) string { return p.A + "|" + p.B }
	ma := map[string]analysis.PairResult{}
	for _, p := range a.Pairs {
		ma[key(p)] = p.Result
	}
	ag := &agreement{Pairs: len(a.Pairs)}
	seen := map[string]bool{}
	for _, p := range b.Pairs {
		k := key(p)
		seen[k] = true
		r, ok := ma[k]
		if !ok {
			ag.Mismatches++
			ag.Examples = appendMax(ag.Examples, "extra pair "+k)
			continue
		}
		if r.State != p.Result.State || !close(r.CommonVolume, p.Result.CommonVolume) || !close(r.MinDistance, p.Result.MinDistance) {
			ag.Mismatches++
			ag.Examples = appendMax(ag.Examples, fmt.Sprintf("%s: %s/%g vs %s/%g", k, r.State, r.CommonVolume, p.Result.State, p.Result.CommonVolume))
		}
	}
	for k := range ma {
		if !seen[k] {
			ag.Mismatches++
			ag.Examples = appendMax(ag.Examples, "missing pair "+k)
		}
	}
	return ag
}

func close(a, b float64) bool {
	m := math.Max(math.Abs(a), math.Abs(b))
	return m == 0 || math.Abs(a-b) <= 1e-9*m
}

func appendMax(s []string, x string) []string {
	if len(s) < 5 {
		return append(s, x)
	}
	return s
}

func write(dir string, runs []run, v analysis.Versions) {
	os.MkdirAll(dir, 0o755)
	stamp := time.Now().UTC().Format("20060102T150405Z")
	host, _ := os.Hostname()
	_ = host
	raw := map[string]any{"environment": map[string]any{"go": runtime.Version(), "goos": runtime.GOOS, "goarch": runtime.GOARCH,
		"cpus": runtime.NumCPU(), "versions": v, "timestamp": stamp}, "runs": runs}
	b, _ := json.MarshalIndent(raw, "", " ")
	check(os.WriteFile(filepath.Join(dir, "raw-"+stamp+".json"), b, 0o644))

	type agg struct{ wall, pairs, parts, bools, hits, misses, q, rss []float64; mism int }
	groups := map[string]*agg{}
	var order []string
	for _, r := range runs {
		k := r.Workload + "\t" + r.Head + "\t" + r.Path
		if groups[k] == nil {
			groups[k] = &agg{}
			order = append(order, k)
		}
		a := groups[k]
		a.wall = append(a.wall, r.WallMs)
		a.pairs = append(a.pairs, float64(r.Stats.PairsComputed))
		a.parts = append(a.parts, float64(r.Stats.PartsComputed))
		a.bools = append(a.bools, float64(r.Stats.BooleanOps+r.Stats.DistanceOps))
		a.hits = append(a.hits, float64(r.Stats.CacheHits))
		a.misses = append(a.misses, float64(r.Stats.CacheMisses))
		a.q = append(a.q, float64(r.Stats.DBQueries))
		a.rss = append(a.rss, float64(r.MaxRSS)/1e6)
		if r.Agreement != nil {
			a.mism += r.Agreement.Mismatches
		}
	}
	var sb strings.Builder
	fmt.Fprintln(&sb, "| Workload | Head | Path | Wall ms (median, min-max) | Part props | Pair checks | Kernel ops | Cache hits | Misses | DB queries | Worker RSS MB | Mismatches |")
	fmt.Fprintln(&sb, "|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|")
	for _, k := range order {
		a := groups[k]
		f := strings.Split(k, "\t")
		lo, hi := minmax(a.wall)
		fmt.Fprintf(&sb, "| %s | %s | %s | %.0f (%.0f-%.0f) | %.0f | %.0f | %.0f | %.0f | %.0f | %.0f | %.0f | %d |\n",
			f[0], f[1], f[2], median(a.wall), lo, hi, median(a.parts), median(a.pairs), median(a.bools), median(a.hits),
			median(a.misses), median(a.q), median(a.rss), a.mism)
	}
	check(os.WriteFile(filepath.Join(dir, "summary-"+stamp+".md"), []byte(sb.String()), 0o644))
	fmt.Print(sb.String())
}

func median(x []float64) float64 {
	s := append([]float64(nil), x...)
	sort.Float64s(s)
	return s[len(s)/2]
}

func minmax(x []float64) (float64, float64) {
	lo, hi := math.Inf(1), math.Inf(-1)
	for _, v := range x {
		lo, hi = math.Min(lo, v), math.Max(hi, v)
	}
	return lo, hi
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "bench-incremental:", err)
		os.Exit(1)
	}
}
