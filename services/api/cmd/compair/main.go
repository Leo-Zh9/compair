// compair compares two revisions of a STEP assembly from the command line.
//
//	compair diff BASE.step HEAD.step
package main

import (
	"bufio"
	"bytes"
	"cmp"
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

	"github.com/Leo-Zh9/compair/services/api/internal/analysis"
	"github.com/Leo-Zh9/compair/services/api/internal/diff"
	"github.com/Leo-Zh9/compair/services/api/internal/geomexec"
	"github.com/Leo-Zh9/compair/services/api/internal/graph"
	"github.com/Leo-Zh9/compair/services/api/internal/match"
	"github.com/Leo-Zh9/compair/services/api/internal/report"
)

func main() {
	command := ""
	if len(os.Args) >= 2 {
		command = os.Args[1]
	}
	switch command {
	case "diff", "git":
		diffCmd(command, os.Args[2:])
	case "prints":
		printsCmd(os.Args[2:])
	case "reprint":
		reprintCmd(os.Args[2:])
	case "analyze":
		analyzeCmd(os.Args[2:])
	case "verify-incremental":
		verifyIncremental(os.Args[2:])
	default:
		fmt.Fprintln(os.Stderr, `usage:
  compair diff [OPTIONS] BASE.step HEAD.step
  compair git [OPTIONS] REV1 REV2 PATH [PATH_AT_REV2]
      [-matcher combined] [-format md|json|csv] [-json-output FILE] [-fail-on categories] [-time-limit 90s]
  compair reprint -stl DIR [-report FILE] [-json-output FILE] REV1 REV2 PATH [PATH_AT_REV2]
  compair analyze [-exhaustive] FILE.step
  compair verify-incremental BASE.step HEAD.step
In two steps, where the second one needs no repository:
  compair prints -stl DIR -out FOLDER REV1 REV2
  compair reprint -prints FOLDER [-report FILE] [-json-output FILE] BASE.step HEAD.step`)
		os.Exit(2)
	}
}

// diffCmd compares two STEP files, or with "git" one file in two commits of the current repository. The
// second path is then for a file that was renamed between them.
func diffCmd(command string, args []string) {
	fs := flag.NewFlagSet(command, flag.ExitOnError)
	matcher := fs.String("matcher", "combined", "exact_id | name_path | geometry | combined")
	format := fs.String("format", "md", "md | json | csv")
	title := fs.String("title", "", "report heading")
	revisions := fs.String("revisions", "", "commits to show after the file names, as REV1,REV2")
	jsonOutput := fs.String("json-output", "", "also write the JSON report to this file")
	failOn := fs.String("fail-on", "", "exit 1 if any change of these comma-separated categories is found")
	limit := fs.Duration("time-limit", 0, "stop checking shapes after this long, for example 90s; 0 means no limit")
	fs.Usage = func() {
		fmt.Fprintln(os.Stderr, "usage: compair diff [OPTIONS] BASE.step HEAD.step\n       compair git [OPTIONS] REV1 REV2 PATH [PATH_AT_REV2]")
		fs.PrintDefaults()
	}
	fs.Parse(args)
	switch *format {
	case "md", "json", "csv":
	default:
		fail(fmt.Errorf("unsupported output format %q; use md, json or csv", *format))
	}
	until := deadline(*limit)
	var r *diff.Report
	var err error
	r1, r2, _ := strings.Cut(*revisions, ",")
	base, head := fs.Arg(0), fs.Arg(1)
	switch {
	case command == "diff" && fs.NArg() == 2:
		r, err = compareFiles(base, head, *matcher, until)
	case command == "git" && (fs.NArg() == 3 || fs.NArg() == 4):
		r1, r2, base, head = base, head, fs.Arg(2), fs.Arg(fs.NArg()-1)
		err = withVersions(r1, r2, base, head, func(old, now string) (err error) {
			r, err = compareFiles(old, now, *matcher, until)
			return err
		})
	default:
		fs.Usage()
		os.Exit(2)
	}
	if err != nil {
		fail(err)
	}
	if *jsonOutput != "" {
		if err := writeJSON(*jsonOutput, r); err != nil {
			fail(err)
		}
	}
	switch *format {
	case "json":
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", " ")
		if err := enc.Encode(r); err != nil {
			fail(err)
		}
	case "csv":
		if err := report.CSV(os.Stdout, r); err != nil {
			fail(err)
		}
	default:
		side := func(path, rev string) string {
			if rev != "" {
				rev = " (" + short(rev) + ")"
			}
			return report.Code(filepath.Base(path)) + rev
		}
		// The Markdown renderer writes incrementally. A buffer retains the first
		// write error, even if rendering continues, so check it before gating.
		out := bufio.NewWriter(os.Stdout)
		report.Markdown(out, cmp.Or(*title, side(base, r1)+" → "+side(head, r2)), r)
		if err := out.Flush(); err != nil {
			fail(err)
		}
	}
	countRun()
	checkChanges(r, *failOn)
}

// compareFiles says on the standard output which file is damaged, for the Action.
func compareFiles(base, head, matcher string, until time.Time) (*diff.Report, error) {
	r, err := run(base, head, matcher, until)
	if damaged := (&geomexec.Damaged{}); errors.As(err, &damaged) {
		which := "the new file"
		if damaged.File == base {
			which = "the old file"
		}
		fmt.Println(strings.Replace(damaged.Text, "the file", which, 1))
	}
	return r, err
}

func writeJSON(path string, value any) error {
	b, err := json.MarshalIndent(value, "", " ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(b, '\n'), 0o644)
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

// fail reports err and exits: 124, as timeout(1) does, when the time ran out, 66 when a file is damaged,
// and 2 otherwise.
func fail(err error) {
	fmt.Fprintln(os.Stderr, "compair:", err)
	if errors.Is(err, geomexec.ErrTime) {
		os.Exit(124)
	}
	if damaged := (&geomexec.Damaged{}); errors.As(err, &damaged) {
		os.Exit(66)
	}
	os.Exit(2)
}

func run(base, head, matcher string, until time.Time) (*diff.Report, error) {
	r, _, _, _, err := runGraphs(base, head, matcher, until, nil)
	return r, err
}

// runGraphs reads both files and compares them, unless done is the report of that comparison.
func runGraphs(base, head, matcher string, until time.Time, done *diff.Report) (*diff.Report, *graph.Assembly, *graph.Assembly, []string, error) {
	opts, err := match.Preset(matcher)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	g := geomexec.New()
	g.Deadline = until
	eb, db, err := g.Extract(base)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	eh, dh, err := g.Extract(head)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	ab, err := graph.New(eb)
	if err != nil {
		return nil, nil, nil, nil, fmt.Errorf("%s: %w", base, err)
	}
	ah, err := graph.New(eh)
	if err != nil {
		return nil, nil, nil, nil, fmt.Errorf("%s: %w", head, err)
	}
	geomDirs := []string{filepath.Join(db, "geom"), filepath.Join(dh, "geom")}
	if done != nil {
		return done, ab, ah, geomDirs, nil
	}
	m := match.Match(ab, ah, opts)
	r, err := diff.Compute(ab, ah, m, geomexec.Equivalence{R: g, GeomDirs: geomDirs})
	if err == nil && (eb.Damaged || eh.Damaged) {
		r.Remarks = append(r.Remarks, diff.Remark{Kind: "left_out",
			Text: "At least one STEP file is damaged. Data such as a color or a property is missing from it."})
	}
	return r, ab, ah, geomDirs, err
}

func analyzeCmd(args []string) {
	fs := flag.NewFlagSet("analyze", flag.ExitOnError)
	exhaustive := fs.Bool("exhaustive", false, "check every pair instead of using the broad phase")
	fs.Parse(args)
	if fs.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "usage: compair analyze [-exhaustive] FILE.step")
		os.Exit(2)
	}
	g := geomexec.New()
	e, dir, err := g.Extract(fs.Arg(0))
	if err != nil {
		fail(err)
	}
	a, err := graph.New(e)
	if err != nil {
		fmt.Fprintln(os.Stderr, "compair:", err)
		os.Exit(2)
	}
	v, err := g.Versions()
	if err != nil {
		fmt.Fprintln(os.Stderr, "compair:", err)
		os.Exit(2)
	}
	out, err := analysis.Run(a, analysis.NewMemoryCache(), geomexec.Executor{R: g, GeomDirs: []string{filepath.Join(dir, "geom")}},
		analysis.Options{Mode: analysis.Baseline, Exhaustive: *exhaustive, Versions: v})
	if err != nil {
		fmt.Fprintln(os.Stderr, "compair:", err)
		os.Exit(2)
	}
	report.Interference(os.Stdout, a, out)
	countRun()
}

// verifyIncremental analyses HEAD from scratch and incrementally after BASE, and
// exits 1 unless both give the same candidate pairs and the same results.
func verifyIncremental(args []string) {
	if len(args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: compair verify-incremental BASE.step HEAD.step")
		os.Exit(2)
	}
	g := geomexec.New()
	die := func(err error) {
		if err != nil {
			fmt.Fprintln(os.Stderr, "compair:", err)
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

// withVersions takes a STEP file out of two commits for as long as use runs.
func withVersions(r1, r2, p1, p2 string, use func(base, head string) error) error {
	dir, err := os.MkdirTemp("", "compair-git-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	base, head := filepath.Join(dir, "base.step"), filepath.Join(dir, "head.step")
	if err := gitShow(r1, p1, base); err != nil {
		return err
	}
	if err := gitShow(r2, p2, head); err != nil {
		return err
	}
	return use(base, head)
}

func gitShow(rev, path, out string) error {
	f, err := os.Create(out)
	if err != nil {
		return err
	}
	cmd := exec.Command("git", "show", rev+":"+path)
	var stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = f, &stderr
	err = cmd.Run()
	closeErr := f.Close()
	if err != nil {
		return fmt.Errorf("git show %s:%s: %w: %s", rev, path, err, strings.TrimSpace(stderr.String()))
	}
	if closeErr != nil {
		return closeErr
	}
	return hydrateGitLFS(out, rev, path)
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
	tmp, err := os.CreateTemp(filepath.Dir(path), "compair-lfs-*")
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
