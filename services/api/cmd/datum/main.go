// datum compares two revisions of a STEP assembly from the command line.
//
//	datum diff [-matcher combined] [-format md|json|csv] BASE.step HEAD.step
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/Leo-Zh9/datum/services/api/internal/analysis"
	"github.com/Leo-Zh9/datum/services/api/internal/diff"
	"github.com/Leo-Zh9/datum/services/api/internal/geomexec"
	"github.com/Leo-Zh9/datum/services/api/internal/graph"
	"github.com/Leo-Zh9/datum/services/api/internal/match"
	"github.com/Leo-Zh9/datum/services/api/internal/report"
)

func main() {
	if len(os.Args) >= 2 && os.Args[1] == "analyze" {
		analyzeCmd(os.Args[2:])
		return
	}
	if len(os.Args) < 2 || os.Args[1] != "diff" {
		fmt.Fprintln(os.Stderr, "usage: datum diff [-matcher combined] [-format md|json|csv] BASE.step HEAD.step")
		os.Exit(2)
	}
	fs := flag.NewFlagSet("diff", flag.ExitOnError)
	matcher := fs.String("matcher", "combined", "exact_id | name_path | geometry | combined")
	format := fs.String("format", "md", "md | json | csv")
	title := fs.String("title", "", "report heading")
	failOn := fs.String("fail-on", "", "exit 1 if any change of these comma-separated categories is found")
	fs.Parse(os.Args[2:])
	if fs.NArg() != 2 {
		fs.Usage()
		os.Exit(2)
	}
	r, err := run(fs.Arg(0), fs.Arg(1), *matcher)
	if err != nil {
		fmt.Fprintln(os.Stderr, "datum:", err)
		os.Exit(2)
	}
	switch *format {
	case "json":
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", " ")
		enc.Encode(r)
	case "csv":
		report.CSV(os.Stdout, r)
	default:
		t := *title
		if t == "" {
			t = fmt.Sprintf("%s → %s", filepath.Base(fs.Arg(0)), filepath.Base(fs.Arg(1)))
		}
		report.Markdown(os.Stdout, t, r)
	}
	if *failOn != "" {
		for _, c := range splitComma(*failOn) {
			if r.Counts[c] > 0 {
				os.Exit(1)
			}
		}
	}
}

func run(base, head, matcher string) (*diff.Report, error) {
	opts, err := match.Preset(matcher)
	if err != nil {
		return nil, err
	}
	g := geomexec.New()
	eb, db, err := g.Extract(base)
	if err != nil {
		return nil, err
	}
	eh, dh, err := g.Extract(head)
	if err != nil {
		return nil, err
	}
	ab, err := graph.New(eb)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", base, err)
	}
	ah, err := graph.New(eh)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", head, err)
	}
	m := match.Match(ab, ah, opts)
	return diff.Compute(ab, ah, m, geomexec.Equivalence{R: g, GeomDirs: []string{filepath.Join(db, "geom"), filepath.Join(dh, "geom")}})
}

func splitComma(s string) []string {
	var out []string
	start := 0
	for i := 0; i <= len(s); i++ {
		if i == len(s) || s[i] == ',' {
			if i > start {
				out = append(out, s[start:i])
			}
			start = i + 1
		}
	}
	return out
}

func analyzeCmd(args []string) {
	fs := flag.NewFlagSet("analyze", flag.ExitOnError)
	exhaustive := fs.Bool("exhaustive", false, "check every pair instead of using the broad phase")
	fs.Parse(args)
	if fs.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "usage: datum analyze [-exhaustive] FILE.step")
		os.Exit(2)
	}
	g := geomexec.New()
	e, dir, err := g.Extract(fs.Arg(0))
	if err != nil {
		fmt.Fprintln(os.Stderr, "datum:", err)
		os.Exit(2)
	}
	a, err := graph.New(e)
	if err != nil {
		fmt.Fprintln(os.Stderr, "datum:", err)
		os.Exit(2)
	}
	v, err := g.Versions()
	if err != nil {
		fmt.Fprintln(os.Stderr, "datum:", err)
		os.Exit(2)
	}
	out, err := analysis.Run(a, analysis.NewMemoryCache(), geomexec.Executor{R: g, GeomDirs: []string{filepath.Join(dir, "geom")}},
		analysis.Options{Mode: analysis.Baseline, Exhaustive: *exhaustive, Versions: v})
	if err != nil {
		fmt.Fprintln(os.Stderr, "datum:", err)
		os.Exit(2)
	}
	report.Interference(os.Stdout, a, out)
}
