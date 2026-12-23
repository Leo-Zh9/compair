package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/diff"
	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
	"github.com/Leo-Zh9/datum/services/api/internal/graph"
	"github.com/Leo-Zh9/datum/services/api/internal/report"
)

var errOutside = errors.New("outside the repository")

// gitNames runs a git command that lists names. They end with a zero byte, because Git otherwise
// puts quotes around names with letters such as ü, and they no longer end in .stl.
func gitNames(args ...string) ([]string, error) {
	cmd := exec.Command("git", args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.Output()
	if exit := (&exec.ExitError{}); errors.As(err, &exit) {
		if strings.Contains(string(exit.Stderr), "is outside repository") {
			return nil, errOutside
		}
		return nil, fmt.Errorf("git %s: %s", args[0], strings.TrimSpace(string(exit.Stderr)))
	}
	return strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00"), err
}

// listSTL lists the STL files of a revision. Where is a folder after "--", or "--full-tree" for all of them.
func listSTL(rev string, where ...string) (found []*stlFile, err error) {
	entries, err := gitNames(append([]string{"ls-tree", "-r", "-z", rev}, where...)...)
	for _, e := range entries { // MODE TYPE BLOB<tab>PATH
		about, path, _ := strings.Cut(e, "\t")
		if strings.EqualFold(filepath.Ext(path), ".stl") {
			found = append(found, &stlFile{Path: path, blob: about[strings.LastIndex(about, " ")+1:]})
		}
	}
	return found, err
}

// reprintCmd answers "which printed parts do I need to make again?" between two
// commits: STL files at REV2 whose shape matches a STEP part that changed or was
// added, plus the two kinds of drift between STEP and STL that show up on the way.
func reprintCmd(args []string) {
	fs := flag.NewFlagSet("reprint", flag.ExitOnError)
	dir := fs.String("stl", "", "directory of STL files in the repository")
	from := fs.String("report", "", "use this JSON report of the same comparison instead of repeating it")
	limit := fs.Duration("time-limit", 0, "stop checking STL files after this long, for example 90s; 0 means no limit")
	list := fs.String("files", "", "check several STEP files: a file with the report, the old and the new path of each, all ended by a zero byte")
	fs.Parse(args)
	until := deadline(*limit)
	die := func(err error) {
		if err != nil {
			fmt.Fprintln(os.Stderr, "datum:", err)
			os.Exit(2)
		}
	}
	r1, r2 := fs.Arg(0), fs.Arg(1)
	var names [][]string // report, old and new path
	switch n := fs.NArg(); {
	case *dir != "" && *list != "" && *from == "" && n == 2:
		b, err := os.ReadFile(*list)
		die(err)
		names = slices.Collect(slices.Chunk(strings.Split(strings.TrimSuffix(string(b), "\x00"), "\x00"), 3))
		if len(names[len(names)-1]) != 3 {
			die(fmt.Errorf("%s does not have three names for each file", *list))
		}
	case *dir != "" && *list == "" && (n == 3 || n == 4):
		names = [][]string{{*from, fs.Arg(2), fs.Arg(n - 1)}}
	default:
		fmt.Fprintln(os.Stderr, "usage: datum reprint -stl DIR [-report FILE] [-time-limit 90s] REV1 REV2 PATH [PATH_AT_REV2]\n       datum reprint -stl DIR -files LIST [-time-limit 90s] REV1 REV2")
		os.Exit(2)
	}
	fmt.Printf("## Reprint list: %s → %s\n\n", short(r1), short(r2))
	found, err := listSTL(r2, "--", *dir)
	if errors.Is(err, errOutside) {
		fmt.Printf("**No prints checked.** %s is not a folder in the repository.\n", report.Code(*dir))
		return
	}
	die(err)
	before, err := listSTL(r1, "--", *dir)
	die(err)
	if len(found) == 0 {
		hint := "Check the name of the folder."
		if len(before) > 0 {
			hint = fmt.Sprintf("It had %d in %s.", len(before), short(r1))
		}
		fmt.Printf("**No prints checked.** %s holds no STL file in %s. %s\n", report.Code(*dir), short(r2), hint)
		return
	}
	tmp, err := os.MkdirTemp("", "datum-reprint-")
	die(err)
	defer os.RemoveAll(tmp)
	type step struct {
		*diff.Report
		old, now *graph.Assembly
		in       string // names the file when there are several
	}
	var steps []step
	parts := map[string]part{} // those that changed in any of the files, before and after
	for _, n := range names {
		at, err := os.MkdirTemp(tmp, "step-")
		die(err)
		base, head := filepath.Join(at, "base.step"), filepath.Join(at, "head.step")
		die(gitShow(context.Background(), r1, n[1], base))
		die(gitShow(context.Background(), r2, n[2], head))
		var done *diff.Report
		if n[0] != "" {
			b, err := os.ReadFile(n[0])
			die(err)
			die(json.Unmarshal(b, &done))
		}
		rep, ab, ah, dirs, err := runGraphs(base, head, "combined", time.Time{}, done)
		die(err)
		add := func(side int, d *extraction.Definition) {
			if d != nil && d.Kind == "part" && d.Props != nil && d.Geometry != "" {
				parts[d.Geometry] = part{filepath.Join(dirs[side], "mesh", d.Geometry+".glb"), d.Props}
			}
		}
		for _, c := range rep.Changes {
			if c.TimedOut() || c.Level == "definition" && (c.Category == diff.GeometryModified || c.Category == diff.Added) {
				add(0, ab.Defs[c.Base])
				add(1, ah.Defs[c.Head])
			}
		}
		in := ""
		if len(names) > 1 {
			in = " in " + report.Code(n[2])
		}
		steps = append(steps, step{rep, ab, ah, in})
	}
	ctx := context.Background()
	if !until.IsZero() {
		var cancel context.CancelFunc
		ctx, cancel = context.WithDeadline(ctx, until)
		defer cancel()
	}
	if err := loadSTL(ctx, r2, found); err != nil {
		os.RemoveAll(tmp)
		die(err)
	}
	die(fitSTL(ctx, found, parts))
	skipped := notChecked(found)
	stls := slices.DeleteFunc(slices.Clone(found), func(f *stlFile) bool { return f.err != nil })
	if len(stls) == 0 && !slices.ContainsFunc(found, func(f *stlFile) bool { return f.err == errGaps || f.err == errSlow || f.err == errSilent }) {
		fmt.Printf("**No prints checked.** None of the STL files in %s could be read (%d). They are damaged, or Git LFS could not load them.\n",
			report.Code(*dir), len(found))
		return
	}
	if len(stls) == 0 {
		skipped = "**No prints checked.**\n\n" + skipped
	}
	// A print has changed when its path had another content before. A path that is new only counts when no
	// print had its content, because the file may just have been moved. A draft that comes in from another
	// folder is a new print, but when the folder had no prints at all, it was itself renamed.
	source := before
	if len(source) == 0 {
		source, err = listSTL(r1, "--full-tree")
		die(err)
	}
	was, known := map[string]string{}, map[string]bool{}
	for _, f := range source {
		was[f.Path], known[f.blob] = f.blob, true
	}
	changedInGit := map[string]bool{}
	still, moved := map[string]bool{}, map[string]bool{} // paths, and the contents and names of files on new paths
	for _, f := range found {
		still[f.Path] = true
		old, before := was[f.Path]
		if !before {
			moved[f.blob], moved[filepath.Base(f.Path)] = true, true
		}
		if f.err == nil { // whether one that was not checked fits a part is not known
			changedInGit[f.Path] = before && old != f.blob || !before && !known[f.blob]
		}
	}
	for _, f := range before {
		if !still[f.Path] && !moved[f.blob] && !moved[filepath.Base(f.Path)] { // deleted
			changedInGit[f.Path] = true
		}
	}

	type line struct{ part, why, stls string }
	var reprint, caughtUp, stale, near, noSTL, unknown []line
	explained := map[string]bool{}
	for _, s := range steps {
		q := s.now.Quantities()
		for _, c := range s.Changes {
			if c.TimedOut() {
				var hits []string
				for _, f := range stls {
					if f.fits[s.now.Defs[c.Head].Geometry].kind >= unproven {
						explained[f.Path] = true
						hits = append(hits, report.Code(f.Path))
					}
				}
				unknown = append(unknown, line{report.Code(c.Name) + s.in, "the shape check ran out of time", strings.Join(hits, ", ")})
				continue
			}
			if c.Level != "definition" || c.Head == "" || (c.Category != diff.GeometryModified && c.Category != diff.Added) {
				continue
			}
			d := s.now.Defs[c.Head]
			if d.Kind != "part" {
				continue
			}
			why, before := "new part", ""
			if c.Category == diff.GeometryModified {
				why, before = "shape changed", s.old.Defs[c.Base].Geometry
			}
			name := fmt.Sprintf("%s (×%d)", report.Code(d.Name), q[c.Head]) + s.in
			var now, old []*stlFile
			var closest *stlFile
			var best fit
			which := ""
			for _, f := range stls {
				n, o := f.fits[d.Geometry], f.fits[before]
				if n.kind == matches {
					now = append(now, f)
				} else if o.kind == matches {
					old = append(old, f)
				}
				if n.better(best) {
					closest, best, which = f, n, "the part"
				}
				if o.better(best) {
					closest, best, which = f, o, "the part before"
				}
			}
			for _, f := range append(slices.Clone(now), old...) {
				explained[f.Path] = true
			}
			var changed []string
			for _, f := range now {
				stl, o := report.Code(f.Path), f.fits[before]
				switch {
				case changedInGit[f.Path]:
					changed = append(changed, stl)
				case before == "":
					caughtUp = append(caughtUp, line{name, "the part is new in the STEP", stl})
				case o.kind == matches:
					near = append(near, line{name, "same size, not proven: it matches the part before and after", stl})
				default:
					// The STL already had the new shape at REV1: the old STEP was behind it.
					caughtUp = append(caughtUp, line{name, "the part before was " + o.how(), stl})
				}
			}
			if len(changed) > 0 {
				reprint = append(reprint, line{name, why, strings.Join(changed, ", ")})
			}
			if len(now) > 0 {
				continue
			}
			for _, f := range old {
				stale = append(stale, line{name, "the part is now " + f.fits[d.Geometry].how(), report.Code(f.Path)})
			}
			switch {
			case len(old) > 0:
			case closest != nil:
				explained[closest.Path] = true
				result := "does not match: " + which + " is " + best.how()
				if best.kind == unproven {
					result = "same size, not proven: " + which + " is " + best.how()
					if best.off > printTol {
						result += ", which can be a small change or a coarse export"
					}
				}
				if changedInGit[closest.Path] {
					result += "; the STL changed too"
				}
				near = append(near, line{name, result, report.Code(closest.Path)})
			default:
				noSTL = append(noSTL, line{name, why, ""})
			}
		}
	}
	var unexplained []string
	for p, is := range changedInGit {
		if is && !explained[p] {
			unexplained = append(unexplained, p)
		}
	}
	sort.Strings(unexplained)

	fmt.Printf("STL files in `%s` are laid over the STEP parts that changed, in any rotation. An STL matches when no point checked is more than %.2f mm from the part. File names do not count, and a mirrored STL does not match.\n\n%s",
		*dir, printTol, skipped)
	missing := "not printed, or the STL is missing"
	if skipped != "" {
		missing += ", or it was not checked"
	}
	table := func(title string, ls []line, col string) {
		if len(ls) == 0 {
			return
		}
		fmt.Printf("**%s**\n\n| Part | Why | %s |\n|---|---|---|\n", title, col)
		for _, l := range ls {
			fmt.Printf("| %s | %s | %s |\n", l.part, l.why, l.stls)
		}
		fmt.Println()
	}
	table("Reprint (the STL changed and so did the part)", reprint, "STL")
	table("No reprint: the STEP caught up with an STL that did not change (the old STEP disagreed with the STL)", caughtUp, "STL, unchanged")
	table("STL looks out of date: the part changed in the STEP, the STL still has the old shape", stale, "STL")
	table("STL does not match the part, or only nearly", near, "Closest STL")
	table("Changed parts with no matching STL ("+missing+")", noSTL, "STL")
	table("Not known (the part may or may not have changed)", unknown, "STL")
	if len(unexplained) > 0 {
		fmt.Printf("**STL files changed in git with no matching part change in the STEP** (re-exported only, or the STEP was not updated)\n\n")
		for _, p := range unexplained {
			fmt.Printf("- %s\n", report.Code(p))
		}
		fmt.Println()
	}
	if len(reprint)+len(caughtUp)+len(stale)+len(near)+len(noSTL)+len(unknown)+len(unexplained) == 0 {
		fmt.Println("Nothing to reprint: no printed part changed shape.")
	}
}

func gitShow(ctx context.Context, rev, path, out string) error {
	cmd := command(ctx, "git", "show", rev+":"+path)
	f, err := os.Create(out)
	if err != nil {
		return err
	}
	defer f.Close()
	cmd.Stdout = f
	if err := cmd.Run(); err != nil {
		return err
	}
	return hydrateGitLFS(ctx, out, rev, path)
}

func rel(a, b float64) float64 {
	m := math.Max(math.Abs(a), math.Abs(b))
	if m == 0 {
		return 0
	}
	return math.Abs(a-b) / m
}
