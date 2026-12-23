// datum compares two revisions of a STEP assembly from the command line.
//
//	datum diff [-matcher combined] [-format md|json|csv] BASE.step HEAD.step
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/analysis"
	"github.com/Leo-Zh9/datum/services/api/internal/diff"
	"github.com/Leo-Zh9/datum/services/api/internal/geomexec"
	"github.com/Leo-Zh9/datum/services/api/internal/graph"
	"github.com/Leo-Zh9/datum/services/api/internal/match"
	"github.com/Leo-Zh9/datum/services/api/internal/report"
)

func main() {
	if len(os.Args) >= 2 && os.Args[1] == "reprint" {
		reprintCmd(os.Args[2:])
		return
	}
	if len(os.Args) >= 2 && os.Args[1] == "git" {
		gitCmd(os.Args[2:])
		return
	}
	if len(os.Args) >= 2 && os.Args[1] == "verify-incremental" {
		verifyIncremental(os.Args[2:])
		return
	}
	if len(os.Args) >= 2 && os.Args[1] == "analyze" {
		analyzeCmd(os.Args[2:])
		return
	}
	if len(os.Args) < 2 || os.Args[1] != "diff" {
		fmt.Fprintln(os.Stderr, `usage:
  datum diff [-matcher combined] [-format md|json|csv] [-fail-on categories] [-part-limit 10m] [-jobs N] BASE.step HEAD.step
  datum git [-format md|json|csv] [-json-output FILE] [-fail-on categories] [-time-limit 90s] [-part-limit 10m] [-jobs N] REV1 REV2 PATH [PATH_AT_REV2]
  datum reprint -stl DIR [-report FILE] [-part-limit 10m] [-jobs N] REV1 REV2 PATH [PATH_AT_REV2]
  datum analyze [-exhaustive] FILE.step
  datum verify-incremental BASE.step HEAD.step`)
		os.Exit(2)
	}
	fs := flag.NewFlagSet("diff", flag.ExitOnError)
	matcher := fs.String("matcher", "combined", "exact_id | name_path | geometry | combined")
	format := fs.String("format", "md", "md | json | csv")
	title := fs.String("title", "", "report heading")
	failOn := fs.String("fail-on", "", "exit 1 if any change of these comma-separated categories is found")
	resources := resourceFlags(fs)
	fs.Parse(os.Args[2:])
	if fs.NArg() != 2 {
		fs.Usage()
		os.Exit(2)
	}
	r, err := run(fs.Arg(0), fs.Arg(1), *matcher, resources())
	if err != nil {
		fail(err)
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
			t = fmt.Sprintf("%s → %s", report.Code(filepath.Base(fs.Arg(0))), report.Code(filepath.Base(fs.Arg(1))))
		}
		report.Markdown(os.Stdout, t, r)
	}
	checkChanges(r, *failOn)
}

func checkChanges(r *diff.Report, categories string) {
	for _, category := range strings.Split(categories, ",") {
		if r.Counts[strings.TrimSpace(category)] > 0 {
			os.Exit(1)
		}
	}
}

// deadline is when work that starts now has to stop. Zero means no limit.
func deadline(limit time.Duration) time.Time {
	if limit == 0 {
		return time.Time{}
	}
	return time.Now().Add(limit)
}

// fail reports err and exits: 124, as timeout(1) does, when the time ran out, and 2 otherwise.
func fail(err error) {
	fmt.Fprintln(os.Stderr, "datum:", err)
	if errors.Is(err, geomexec.ErrTime) {
		os.Exit(124)
	}
	os.Exit(2)
}

// resourceFlags adds the options that say how much a comparison may use. The result is ready
// after the flags are parsed.
func resourceFlags(fs *flag.FlagSet) func() *geomexec.Runner {
	g := geomexec.New()
	jobs := fs.Int("jobs", 0, "check at most this many parts at the same time; 0 means one for each processor. Never more than fit in the free memory")
	part := fs.Duration("part-limit", 0, "give up on a part whose check takes longer than this, for example 10m; 0 means no limit")
	return func() *geomexec.Runner {
		if *jobs < 0 || *part < 0 {
			fmt.Fprintln(os.Stderr, "datum: -jobs and -part-limit cannot be negative")
			os.Exit(2)
		}
		if *jobs > 0 {
			g.Jobs = *jobs
		}
		g.PartLimit = *part
		return g
	}
}

func run(base, head, matcher string, g *geomexec.Runner) (*diff.Report, error) {
	r, _, _, err := runGraphs(base, head, matcher, g, nil)
	return r, err
}

// runGraphs reads both files and compares them, unless done is the report of that comparison.
func runGraphs(base, head, matcher string, g *geomexec.Runner, done *diff.Report) (*diff.Report, *graph.Assembly, *graph.Assembly, error) {
	opts, err := match.Preset(matcher)
	if err != nil {
		return nil, nil, nil, err
	}
	files, dirs, err := g.ExtractPair(base, head)
	if err != nil {
		return nil, nil, nil, err
	}
	ab, err := graph.New(files[0])
	if err != nil {
		return nil, nil, nil, fmt.Errorf("%s: %w", base, err)
	}
	ah, err := graph.New(files[1])
	if err != nil {
		return nil, nil, nil, fmt.Errorf("%s: %w", head, err)
	}
	if done != nil {
		return done, ab, ah, nil
	}
	m := match.Match(ab, ah, opts)
	r, err := diff.Compute(ab, ah, m, geomexec.Equivalence{R: g, GeomDirs: []string{filepath.Join(dirs[0], "geom"), filepath.Join(dirs[1], "geom")}})
	return r, ab, ah, err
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

// verifyIncremental analyses HEAD from scratch and incrementally after BASE, and
// exits 1 unless both give the same candidate pairs and the same results.
func verifyIncremental(args []string) {
	if len(args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: datum verify-incremental BASE.step HEAD.step")
		os.Exit(2)
	}
	g := geomexec.New()
	die := func(err error) {
		if err != nil {
			fmt.Fprintln(os.Stderr, "datum:", err)
			os.Exit(2)
		}
	}
	eb, db, err := g.Extract(args[0])
	die(err)
	eh, dh, err := g.Extract(args[1])
	die(err)
	ab, err := graph.New(eb)
	die(err)
	ah, err := graph.New(eh)
	die(err)
	v, err := g.Versions()
	die(err)
	ex := geomexec.Executor{R: g, GeomDirs: []string{filepath.Join(db, "geom"), filepath.Join(dh, "geom")}}
	full, err := analysis.Run(ah, analysis.NewMemoryCache(), ex, analysis.Options{Mode: analysis.Baseline, Versions: v})
	die(err)
	cache := analysis.NewMemoryCache()
	prev, err := analysis.Run(ab, cache, ex, analysis.Options{Mode: analysis.Baseline, Versions: v})
	die(err)
	prior, err := analysis.PriorFrom(ab, ah, match.Match(ab, ah, match.Combined), prev, 200000)
	die(err)
	inc, err := analysis.Run(ah, cache, ex, analysis.Options{Mode: analysis.Incremental, Versions: v, Prior: prior})
	die(err)
	want := map[string]analysis.PairResult{}
	for _, p := range full.Pairs {
		want[p.A+"|"+p.B] = p.Result
	}
	bad := 0
	for _, p := range inc.Pairs {
		w, ok := want[p.A+"|"+p.B]
		if !ok || w.State != p.Result.State || w.CommonVolume != p.Result.CommonVolume || w.MinDistance != p.Result.MinDistance {
			bad++
		}
		delete(want, p.A+"|"+p.B)
	}
	bad += len(want)
	fmt.Printf("pairs %d, recomputed %d of %d, mismatches %d\n", len(full.Pairs), inc.Stats.PairsComputed, full.Stats.PairsComputed, bad)
	if bad > 0 {
		os.Exit(1)
	}
}

// gitCmd diffs a STEP file between two commits of the current repository. The
// second path is for files renamed between the commits.
func gitCmd(args []string) {
	fs := flag.NewFlagSet("git", flag.ExitOnError)
	failOn := fs.String("fail-on", "", "exit 1 for these comma-separated change categories")
	format := fs.String("format", "md", "md | json | csv")
	jsonOutput := fs.String("json-output", "", "also write the JSON report to this file")
	limit := fs.Duration("time-limit", 0, "stop checking shapes after this long, for example 90s; 0 means no limit")
	resources := resourceFlags(fs)
	fs.Parse(args)
	g := resources()
	g.Deadline = deadline(*limit)
	if fs.NArg() < 3 || fs.NArg() > 4 {
		fmt.Fprintln(os.Stderr, "usage: datum git [-format md|json|csv] [-json-output FILE] [-fail-on categories] [-time-limit 90s] [-part-limit 10m] [-jobs N] REV1 REV2 PATH [PATH_AT_REV2]")
		os.Exit(2)
	}
	r1, r2, p1 := fs.Arg(0), fs.Arg(1), fs.Arg(2)
	p2 := p1
	if fs.NArg() == 4 {
		p2 = fs.Arg(3)
	}
	dir, err := os.MkdirTemp("", "datum-git-")
	if err != nil {
		fmt.Fprintln(os.Stderr, "datum:", err)
		os.Exit(2)
	}
	defer os.RemoveAll(dir)
	show := func(rev, path, out string) error {
		cmd := exec.Command("git", "show", rev+":"+path)
		f, err := os.Create(out)
		if err != nil {
			return err
		}
		cmd.Stdout = f
		cmd.Stderr = os.Stderr
		err = cmd.Run()
		closeErr := f.Close()
		if err != nil {
			return fmt.Errorf("git show %s:%s: %w", rev, path, err)
		}
		if closeErr != nil {
			return closeErr
		}
		return hydrateGitLFS(out, rev, path)
	}
	base, head := filepath.Join(dir, "base.step"), filepath.Join(dir, "head.step")
	if err := show(r1, p1, base); err != nil {
		fmt.Fprintln(os.Stderr, "datum:", err)
		os.Exit(2)
	}
	if err := show(r2, p2, head); err != nil {
		fmt.Fprintln(os.Stderr, "datum:", err)
		os.Exit(2)
	}
	r, err := run(base, head, "combined", g)
	if err != nil {
		fail(err)
	}
	if *jsonOutput != "" {
		f, err := os.Create(*jsonOutput)
		if err != nil {
			fmt.Fprintln(os.Stderr, "datum:", err)
			os.Exit(2)
		}
		enc := json.NewEncoder(f)
		enc.SetIndent("", " ")
		if err := enc.Encode(r); err != nil {
			f.Close()
			fmt.Fprintln(os.Stderr, "datum:", err)
			os.Exit(2)
		}
		if err := f.Close(); err != nil {
			fmt.Fprintln(os.Stderr, "datum:", err)
			os.Exit(2)
		}
	}
	switch *format {
	case "json":
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", " ")
		enc.Encode(r)
	case "csv":
		report.CSV(os.Stdout, r)
	default:
		report.Markdown(os.Stdout, fmt.Sprintf("%s (%s) → %s (%s)", report.Code(filepath.Base(p1)), short(r1), report.Code(filepath.Base(p2)), short(r2)), r)
	}
	checkChanges(r, *failOn)
}

const gitLFSPointer = "version https://git-lfs.github.com/spec/v1\n"

// hydrateGitLFS replaces a pointer stored in a Git commit with its real file.
// git show reads the Git object directly, so the LFS smudge filter must be run
// explicitly for both historical revisions.
func hydrateGitLFS(path, rev, sourcePath string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	prefix := make([]byte, len(gitLFSPointer))
	n, readErr := io.ReadFull(f, prefix)
	closeErr := f.Close()
	if closeErr != nil {
		return closeErr
	}
	if n != len(prefix) || readErr != nil || !bytes.Equal(prefix, []byte(gitLFSPointer)) {
		return nil
	}

	in, err := os.Open(path)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp, err := os.CreateTemp(filepath.Dir(path), "datum-lfs-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)

	cmd := exec.Command("git", "lfs", "smudge")
	cmd.Stdin = in
	cmd.Stdout = tmp
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		tmp.Close()
		return fmt.Errorf("could not load Git LFS file %s:%s: %w: %s (ensure Git LFS is installed and the object is accessible)", rev, sourcePath, err, strings.TrimSpace(stderr.String()))
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	expanded, err := os.Open(tmpPath)
	if err != nil {
		return err
	}
	expandedPrefix := make([]byte, len(gitLFSPointer))
	n, _ = io.ReadFull(expanded, expandedPrefix)
	closeErr = expanded.Close()
	if closeErr != nil {
		return closeErr
	}
	if n == len(expandedPrefix) && bytes.Equal(expandedPrefix, []byte(gitLFSPointer)) {
		return fmt.Errorf("Git LFS left a pointer instead of its file for %s:%s", rev, sourcePath)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	return nil
}

func short(rev string) string {
	if len(rev) > 10 {
		return rev[:10]
	}
	return rev
}
