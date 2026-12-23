package main

import (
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
	"sync"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/diff"
	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
	"github.com/Leo-Zh9/datum/services/api/internal/geomexec"
	"github.com/Leo-Zh9/datum/services/api/internal/graph"
	"github.com/Leo-Zh9/datum/services/api/internal/report"
	"github.com/Leo-Zh9/datum/services/api/internal/stl"
)

// Shape tolerances for tying an STL to a STEP part. STL meshes approximate curved
// faces, so volume and area are compared loosely; mirror-image parts match each other.
const (
	stlVolumeTol = 0.02
	stlAreaTol   = 0.03
)

type stlFile struct {
	Path, blob string
	Shape      *stl.Shape // nil when the file could not be read
	err        error
}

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

// measureSTL reads the files, several at a time because Git LFS may have to load each one. The shapes
// are kept in the cache, so that the next STEP file in the same review does not read them again.
func measureSTL(rev string, found []*stlFile, tmp string) {
	cache := filepath.Join(geomexec.New().CacheDir, "stl-1")
	var wait sync.WaitGroup
	slots := make(chan struct{}, 8)
	for i, f := range found {
		wait.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			kept := filepath.Join(cache, f.blob+".json")
			if b, err := os.ReadFile(kept); err == nil && json.Unmarshal(b, &f.Shape) == nil && f.Shape != nil {
				return
			}
			f.Shape = nil
			file := filepath.Join(tmp, fmt.Sprintf("%d.stl", i))
			defer os.Remove(file)
			if f.err = gitShow(rev, f.Path, file); f.err != nil {
				return
			}
			shape, err := stl.Read(file)
			if err == nil && shape.Triangles == 0 {
				err = errors.New("no triangles")
			}
			if err != nil {
				f.err = fmt.Errorf("%s: %w", f.Path, err)
				return
			}
			f.Shape = shape
			if err := keep(kept, shape); err != nil {
				fmt.Fprintln(os.Stderr, "datum: could not keep a shape for later:", err)
			}
		})
	}
	wait.Wait()
}

func keep(path string, shape *stl.Shape) error {
	b, err := json.Marshal(shape)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), "new-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name()) // gone already when it was renamed
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// reprintCmd answers "which printed parts do I need to make again?" between two
// commits: STL files at REV2 whose shape matches a STEP part that changed or was
// added, plus the two kinds of drift between STEP and STL that show up on the way.
func reprintCmd(args []string) {
	fs := flag.NewFlagSet("reprint", flag.ExitOnError)
	dir := fs.String("stl", "", "directory of STL files in the repository")
	from := fs.String("report", "", "use this JSON report of the same comparison instead of repeating it")
	fs.Parse(args)
	if fs.NArg() < 3 || fs.NArg() > 4 || *dir == "" {
		fmt.Fprintln(os.Stderr, "usage: datum reprint -stl DIR [-report FILE] REV1 REV2 PATH [PATH_AT_REV2]")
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
	rep, ab, ah, err := runGraphs(base, head, "combined", time.Time{}, done)
	die(err)

	measureSTL(r2, found, tmp)
	stls := map[string]*stlFile{}
	var unread []string
	for _, f := range found {
		if f.Shape != nil {
			stls[f.Path] = f
			continue
		}
		if len(unread) == 0 { // the others mostly fail for the same reason
			fmt.Fprintln(os.Stderr, "datum:", f.err)
		}
		unread = append(unread, f.Path)
	}
	if len(stls) == 0 {
		fmt.Printf("**No prints checked.** None of the STL files in %s could be read (%d). They are damaged, or Git LFS could not load them.\n",
			report.Code(*dir), len(unread))
		return
	}
	changedInGit := map[string]bool{}
	names, err := gitNames("diff", "-z", "--name-only", "-M", r1, r2, "--", *dir)
	die(err)
	for _, p := range names {
		changedInGit[p] = true
	}
	for _, p := range unread {
		delete(changedInGit, p) // whether it fits a part is not known
	}
	match := func(p *extraction.Props) []string {
		var hits []string
		for _, f := range stls {
			if p != nil && rel(f.Shape.Volume, p.Volume) <= stlVolumeTol && rel(f.Shape.Area, p.Area) <= stlAreaTol {
				hits = append(hits, f.Path)
			}
		}
		sort.Strings(hits)
		return hits
	}

	q := ah.Quantities()
	// errTo: how far an STL's measurements are from a part's (relative volume plus area).
	errTo := func(f *stlFile, p *extraction.Props) float64 {
		if p == nil {
			return math.Inf(1)
		}
		return rel(f.Shape.Volume, p.Volume) + rel(f.Shape.Area, p.Area)
	}
	type line struct{ part, why, stls string }
	files := func(paths []string) string {
		quoted := make([]string, len(paths))
		for i, p := range paths {
			quoted[i] = report.Code(p)
		}
		return strings.Join(quoted, ", ")
	}
	var reprint, caughtUp, stale, noSTL, unknown []line
	explained := map[string]bool{}
	for _, c := range rep.Changes {
		unmatched := c.Level == "definition" && c.Category == diff.UnresolvedIdentity && ah.Defs[c.Head].Kind == "part"
		if unmatched || c.Level == "definition" && c.Category == diff.GeometryUnknown {
			why := "the shape check gave no clear answer"
			if c.TimedOut() {
				why = "the shape check ran out of time"
			}
			hits := match(ah.Defs[c.Head].Props)
			if unmatched {
				why = "more than one plausible match; needs confirmation"
				var pairs []struct{ Head string }
				b, _ := json.Marshal(c.Evidence) // a list of pairs, also when it was read from a file
				json.Unmarshal(b, &pairs)
				for _, p := range pairs {
					hits = append(hits, match(ah.Defs[p.Head].Props)...)
				}
				slices.Sort(hits)
				hits = slices.Compact(hits)
			}
			for _, p := range hits {
				explained[p] = true
			}
			unknown = append(unknown, line{report.Code(c.Name), why, files(hits)})
			continue
		}
		if c.Level != "definition" || c.Head == "" || (c.Category != diff.GeometryModified && c.Category != diff.Added) {
			continue
		}
		d := ah.Defs[c.Head]
		if d.Kind != "part" {
			continue
		}
		why := "new part"
		if c.Category == diff.GeometryModified {
			why = "shape changed"
		}
		name := fmt.Sprintf("%s (×%d)", report.Code(d.Name), q[c.Head])
		now := match(d.Props)
		// Keep only the closest STL (to either shape), and exact ties such as mirrored pairs.
		if len(now) > 1 {
			best := math.Inf(1)
			score := map[string]float64{}
			for _, p := range now {
				e := errTo(stls[p], d.Props)
				if c.Category == diff.GeometryModified {
					e = math.Min(e, errTo(stls[p], ab.Defs[c.Base].Props))
				}
				score[p] = e
				best = math.Min(best, e)
			}
			var keep []string
			for _, p := range now {
				if score[p] <= best+1e-4 {
					keep = append(keep, p)
				}
			}
			now = keep
		}
		if len(now) > 0 {
			var changed, same []string
			for _, p := range now {
				explained[p] = true
				if changedInGit[p] {
					changed = append(changed, p)
				} else {
					same = append(same, p)
				}
			}
			if len(changed) > 0 {
				reprint = append(reprint, line{name, why, files(changed)})
			}
			for _, p := range same {
				f := stls[p]
				eNew := errTo(f, d.Props)
				eOld := math.Inf(1)
				if c.Category == diff.GeometryModified {
					eOld = errTo(f, ab.Defs[c.Base].Props)
				}
				detail := fmt.Sprintf("STL volume %.1f mm³; part before %s, after %.1f", f.Shape.Volume, volOf(ab, c.Base), d.Props.Volume)
				if eNew <= eOld {
					// The STL already had the new shape at REV1: the old STEP was behind it.
					caughtUp = append(caughtUp, line{name, detail, report.Code(p)})
				} else {
					stale = append(stale, line{name, detail, report.Code(p)})
				}
			}
			continue
		}
		if c.Category == diff.GeometryModified {
			if old := match(ab.Defs[c.Base].Props); len(old) > 0 {
				for _, p := range old {
					explained[p] = true
				}
				stale = append(stale, line{name, "STEP changed, but this STL still has the old shape", files(old)})
				continue
			}
		}
		noSTL = append(noSTL, line{name, why, ""})
	}
	var unexplained []string
	for p := range changedInGit {
		if p != "" && strings.EqualFold(filepath.Ext(p), ".stl") && !explained[p] {
			unexplained = append(unexplained, p)
		}
	}
	sort.Strings(unexplained)

	fmt.Printf("STL files in `%s` are tied to STEP parts by shape (volume within %.0f%%, surface area within %.0f%%), not by file name. Mirror-image parts match each other.\n\n",
		*dir, stlVolumeTol*100, stlAreaTol*100)
	fmt.Print("This check compares sizes only. It can miss a moved hole, a mirrored part and other changes that keep the size, also under **No reprint**. Look at the parts that changed before you decide.\n\n")
	missing := "not printed, or the STL is missing"
	if n := len(unread); n > 0 {
		more := ""
		if n > 10 {
			more = fmt.Sprintf(" and %d more", n-10)
		}
		fmt.Printf("**%d of %d STL files could not be read.** They are damaged, or Git LFS could not load them: %s%s.\n\n",
			n, len(found), files(unread[:min(n, 10)]), more)
		missing += ", or it could not be read"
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
	table("Changed parts with no matching STL ("+missing+")", noSTL, "STL")
	table("Not known (the part may or may not have changed)", unknown, "STL")
	if len(unexplained) > 0 {
		fmt.Printf("**STL files changed in git with no matching part change in the STEP** (re-exported only, or the STEP was not updated)\n\n")
		for _, p := range unexplained {
			fmt.Printf("- %s\n", report.Code(p))
		}
		fmt.Println()
	}
	if len(reprint)+len(caughtUp)+len(stale)+len(noSTL)+len(unknown)+len(unexplained) == 0 {
		fmt.Println("No print to make again was found.")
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

func volOf(a *graph.Assembly, key string) string {
	if d, ok := a.Defs[key]; ok && d.Props != nil {
		return fmt.Sprintf("%.1f", d.Props.Volume)
	}
	return "none"
}
