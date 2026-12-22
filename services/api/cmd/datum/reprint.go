package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/diff"
	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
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
	Path  string
	Shape *stl.Shape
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

	stls := map[string]*stlFile{}
	for _, rev := range []string{r2, r1} {
		out, err := exec.Command("git", "ls-tree", "-r", "--name-only", rev, "--", *dir).Output()
		die(err)
		for _, p := range strings.Split(strings.TrimSpace(string(out)), "\n") {
			if !strings.EqualFold(filepath.Ext(p), ".stl") {
				continue
			}
			key := rev + ":" + p
			f := filepath.Join(tmp, fmt.Sprintf("%d.stl", len(stls)))
			if gitShow(rev, p, f) != nil {
				continue
			}
			sh, err := stl.Read(f)
			if err != nil {
				continue
			}
			stls[key] = &stlFile{Path: p, Shape: sh}
		}
	}
	changedInGit := map[string]bool{}
	out, _ := exec.Command("git", "diff", "--name-only", "-M", r1, r2, "--", *dir).Output()
	for _, p := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		changedInGit[p] = true
	}
	matchAt := func(rev string, p *extraction.Props) []string {
		var hits []string
		for k, f := range stls {
			if !strings.HasPrefix(k, rev+":") || p == nil {
				continue
			}
			if rel(f.Shape.Volume, p.Volume) <= stlVolumeTol && rel(f.Shape.Area, p.Area) <= stlAreaTol {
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
	byPath := map[string]*stlFile{}
	for k, f := range stls {
		if strings.HasPrefix(k, r2+":") {
			byPath[f.Path] = f
		}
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
		if c.TimedOut() {
			hits := matchAt(r2, ah.Defs[c.Head].Props)
			for _, p := range hits {
				explained[p] = true
			}
			unknown = append(unknown, line{report.Code(c.Name), "the shape check ran out of time", files(hits)})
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
		now := matchAt(r2, d.Props)
		// Keep only the closest STL (to either shape), and exact ties such as mirrored pairs.
		if len(now) > 1 {
			best := math.Inf(1)
			score := map[string]float64{}
			for _, p := range now {
				e := errTo(byPath[p], d.Props)
				if c.Category == diff.GeometryModified {
					e = math.Min(e, errTo(byPath[p], ab.Defs[c.Base].Props))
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
				f := byPath[p]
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
			if old := matchAt(r1, ab.Defs[c.Base].Props); len(old) > 0 {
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

	fmt.Printf("## Reprint list: %s → %s\n\n", short(r1), short(r2))
	fmt.Printf("STL files in `%s` are tied to STEP parts by shape (volume within %.0f%%, surface area within %.0f%%), not by file name. Mirror-image parts match each other.\n\n",
		*dir, stlVolumeTol*100, stlAreaTol*100)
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
	table("Changed parts with no matching STL (not printed, or the STL is missing)", noSTL, "STL")
	table("Not known (the part may or may not have changed)", unknown, "STL")
	if len(unexplained) > 0 {
		fmt.Printf("**STL files changed in git with no matching part change in the STEP** (re-exported only, or the STEP was not updated)\n\n")
		for _, p := range unexplained {
			fmt.Printf("- %s\n", report.Code(p))
		}
		fmt.Println()
	}
	if len(reprint)+len(caughtUp)+len(stale)+len(noSTL)+len(unknown)+len(unexplained) == 0 {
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
	return cmd.Run()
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
