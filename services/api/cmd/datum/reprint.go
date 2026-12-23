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

func listSTL(rev, dir string) (found []*stlFile, err error) {
	entries, err := gitNames("ls-tree", "-r", "-z", rev, "--", dir)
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
	fs.Parse(args)
	until := deadline(*limit)
	if fs.NArg() < 3 || fs.NArg() > 4 || *dir == "" {
		fmt.Fprintln(os.Stderr, "usage: datum reprint -stl DIR [-report FILE] [-time-limit 90s] REV1 REV2 PATH [PATH_AT_REV2]")
		os.Exit(2)
	}
	die := func(err error) {
		if err != nil {
			fmt.Fprintln(os.Stderr, "datum:", err)
			os.Exit(2)
		}
	}
	r1, r2, p1 := fs.Arg(0), fs.Arg(1), fs.Arg(2)
	p2 := p1
	if fs.NArg() == 4 {
		p2 = fs.Arg(3)
	}
	fmt.Printf("## Reprint list: %s → %s\n\n", short(r1), short(r2))
	found, err := listSTL(r2, *dir)
	if errors.Is(err, errOutside) {
		fmt.Printf("**No prints checked.** %s is not a folder in the repository.\n", report.Code(*dir))
		return
	}
	die(err)
	if len(found) == 0 {
		before, err := listSTL(r1, *dir)
		die(err)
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
	base, head := filepath.Join(tmp, "base.step"), filepath.Join(tmp, "head.step")
	die(gitShow(r1, p1, base))
	die(gitShow(r2, p2, head))
	var done *diff.Report
	if *from != "" {
		b, err := os.ReadFile(*from)
		die(err)
		die(json.Unmarshal(b, &done))
	}
	rep, ab, ah, dirs, err := runGraphs(base, head, "combined", time.Time{}, done)
	die(err)

	// The parts that changed, before and after.
	parts := map[string]part{}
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
	die(loadSTL(r2, found))
	ctx := context.Background()
	if !until.IsZero() {
		var cancel context.CancelFunc
		ctx, cancel = context.WithDeadline(ctx, until)
		defer cancel()
	}
	die(fitSTL(ctx, found, parts))
	skipped := notChecked(found)
	stls := slices.DeleteFunc(slices.Clone(found), func(f *stlFile) bool { return f.err != nil })
	if len(stls) == 0 && !slices.ContainsFunc(found, func(f *stlFile) bool { return f.err == errGaps || f.err == errSlow }) {
		fmt.Printf("**No prints checked.** None of the STL files in %s could be read (%d). They are damaged, or Git LFS could not load them.\n",
			report.Code(*dir), len(found))
		return
	}
	changedInGit := map[string]bool{}
	names, err := gitNames("diff", "-z", "--name-only", "-M", r1, r2, "--", *dir)
	die(err)
	for _, p := range names {
		changedInGit[p] = true
	}
	for _, f := range found {
		if f.err != nil {
			delete(changedInGit, f.Path) // whether it fits a part is not known
		}
	}

	q := ah.Quantities()
	type line struct{ part, why, stls string }
	var reprint, caughtUp, stale, near, noSTL, unknown []line
	explained := map[string]bool{}
	for _, c := range rep.Changes {
		if c.TimedOut() {
			var hits []string
			for _, f := range stls {
				if f.fits[ah.Defs[c.Head].Geometry].kind >= unproven {
					explained[f.Path] = true
					hits = append(hits, report.Code(f.Path))
				}
			}
			unknown = append(unknown, line{report.Code(c.Name), "the shape check ran out of time", strings.Join(hits, ", ")})
			continue
		}
		if c.Level != "definition" || c.Head == "" || (c.Category != diff.GeometryModified && c.Category != diff.Added) {
			continue
		}
		d := ah.Defs[c.Head]
		if d.Kind != "part" {
			continue
		}
		why, before := "new part", ""
		if c.Category == diff.GeometryModified {
			why, before = "shape changed", ab.Defs[c.Base].Geometry
		}
		name := fmt.Sprintf("%s (×%d)", report.Code(d.Name), q[c.Head])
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
	var unexplained []string
	for p := range changedInGit {
		if p != "" && strings.EqualFold(filepath.Ext(p), ".stl") && !explained[p] {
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

func gitShow(rev, path, out string) error {
	cmd := exec.Command("git", "show", rev+":"+path)
	f, err := os.Create(out)
	if err != nil {
		return err
	}
	defer f.Close()
	cmd.Stdout = f
	if err := cmd.Run(); err != nil {
		return err
	}
	return hydrateGitLFS(out, rev, path)
}

func rel(a, b float64) float64 {
	m := math.Max(math.Abs(a), math.Abs(b))
	if m == 0 {
		return 0
	}
	return math.Abs(a-b) / m
}
