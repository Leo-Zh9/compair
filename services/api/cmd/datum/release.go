package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/Leo-Zh9/datum/services/api/internal/geomexec"
	"github.com/Leo-Zh9/datum/services/api/internal/graph"
	"github.com/Leo-Zh9/datum/services/api/internal/report"
	"github.com/Leo-Zh9/datum/services/api/internal/stl"
)

type printResult struct {
	File   string   `json:"file"`
	Result string   `json:"result"` // matches, not_proven, no_match or not_checked
	Parts  []string `json:"parts"`  // what it matches, or the closest one
	Why    string   `json:"why,omitempty"`
}

type printReport struct {
	Format    string        `json:"format"`
	Step      []string      `json:"step"`
	Folder    string        `json:"folder"`
	Tolerance float64       `json:"tolerance_mm"`
	Prints    []printResult `json:"prints"`
	Missing   []string      `json:"parts_without_print"`
}

// printsCmd answers for one revision: which STL files have the shape of a part in the STEP files,
// which have the shape of none, and which parts have no STL file.
func printsCmd(args []string) {
	flags := flag.NewFlagSet("prints", flag.ExitOnError)
	format := flags.String("format", "md", "md | json")
	limit := flags.Duration("time-limit", 0, "stop checking STL files after this long, for example 90s; 0 means no limit")
	flags.Parse(args)
	until := deadline(*limit)
	if flags.NArg() < 2 {
		fmt.Fprintln(os.Stderr, "usage: datum prints [-format md|json] [-time-limit 90s] FILE.step [FILE.step ...] FOLDER")
		os.Exit(2)
	}
	ctx := context.Background()
	if !until.IsZero() {
		var cancel context.CancelFunc
		ctx, cancel = context.WithDeadline(ctx, until)
		defer cancel()
	}
	g := geomexec.New()
	g.Deadline = until
	last := flags.NArg() - 1
	r, err := checkPrints(ctx, g, flags.Args()[:last], flags.Arg(last))
	if err != nil {
		fail(err)
	}
	if *format == "json" {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", " ")
		enc.Encode(r)
		return
	}
	r.markdown()
}

func checkPrints(ctx context.Context, g *geomexec.Runner, steps []string, dir string) (*printReport, error) {
	r := &printReport{Format: "datum.prints/1", Folder: dir, Tolerance: printTol, Missing: []string{}}
	var files []*stlFile
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() && strings.EqualFold(filepath.Ext(path), ".stl") {
			name, _ := filepath.Rel(dir, path) // path starts with dir
			files = append(files, &stlFile{Path: filepath.ToSlash(name), file: path})
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("%s holds no STL file", dir)
	}
	parts, names := map[string]part{}, map[string][]string{}
	var order []string // of the geometries, as in the STEP files
	for _, step := range steps {
		r.Step = append(r.Step, filepath.Base(step))
		e, cache, err := g.Extract(step)
		if err != nil {
			return nil, err
		}
		a, err := graph.New(e)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", step, err)
		}
		for _, key := range a.DefKeys() {
			d := a.Defs[key]
			if d.Kind != "part" || d.Props == nil || d.Props.Volume <= 0 {
				continue
			}
			if _, ok := parts[d.Geometry]; !ok {
				parts[d.Geometry] = part{filepath.Join(cache, "mesh", d.Geometry+".glb"), d.Props}
				order = append(order, d.Geometry)
			}
			if !slices.Contains(names[d.Geometry], d.Name) {
				names[d.Geometry] = append(names[d.Geometry], d.Name)
			}
		}
	}
	if len(parts) == 0 {
		return nil, errors.New("the STEP files hold no solid part")
	}
	if err := fitSTL(ctx, files, parts); err != nil {
		return nil, err
	}
	printed := map[string]bool{}
	for _, f := range files {
		x := printResult{File: f.Path, Result: "no_match", Parts: []string{}}
		var best fit
		for _, geometry := range order {
			n := f.fits[geometry]
			switch {
			case n.kind == matches && best.kind == matches:
				x.Parts = append(x.Parts, names[geometry]...)
			case n.better(best):
				best, x.Parts = n, slices.Clone(names[geometry])
			}
			printed[geometry] = printed[geometry] || n.kind >= unproven
		}
		switch {
		case f.err != nil:
			x.Result, x.Why = "not_checked", f.err.Error()
		case best.kind == matches:
			x.Result = "matches"
		case best.kind == unproven:
			x.Result, x.Why = "not_proven", best.how()
		case best.kind > another:
			x.Why = best.how()
		default:
			s, err := stl.Read(f.file)
			if err != nil {
				return nil, err
			}
			if n := s.Bodies(); n > 1 {
				x.Result, x.Why = "not_checked", fmt.Sprintf("it holds %d separate bodies", n)
			}
		}
		r.Prints = append(r.Prints, x)
	}
	for _, geometry := range order {
		if !printed[geometry] {
			r.Missing = append(r.Missing, names[geometry]...)
		}
	}
	return r, nil
}

func (r *printReport) markdown() {
	list := func(names []string, sep string) string {
		quoted := make([]string, len(names))
		for i, n := range names {
			quoted[i] = report.Code(n)
		}
		return strings.Join(quoted, sep)
	}
	rows, count := map[string]string{}, map[string]int{}
	for _, p := range r.Prints {
		result, part := "", list(p.Parts, " or ")
		switch p.Result {
		case "matches":
			result = "Matches"
		case "not_proven":
			result = "Same size, not proven"
			part += " is " + p.Why
			if strings.HasSuffix(p.Why, "mm off") {
				part += ", which can be a small change or a coarse export"
			}
		case "no_match":
			result = "Matches no part"
			if p.Why == "" {
				part = "none is close"
			} else {
				part = "the closest, " + part + ", is " + p.Why
			}
		default:
			result, part = "Not checked", p.Why
		}
		rows[p.Result] += fmt.Sprintf("| %s | %s | %s |\n", report.Code(p.File), result, part)
		count[p.Result]++
	}
	fmt.Printf("## Prints and %s\n\n**%d prints: %d match a part, %d match no part, %d not proven, %d not checked.**\n\n",
		list(r.Step, ", "), len(r.Prints), count["matches"], count["no_match"], count["not_proven"], count["not_checked"])
	fmt.Printf("An STL matches when no point checked is more than %.2f mm from the part, in any rotation. File names do not count.\n\n", r.Tolerance)
	const head = "| Print | Result | Part |\n|---|---|---|\n"
	if bad := rows["no_match"] + rows["not_proven"] + rows["not_checked"]; bad != "" {
		fmt.Print(head, bad, "\n")
	}
	if good := rows["matches"]; good != "" {
		fmt.Print("<details><summary>Prints that match</summary>\n\n", head, good, "\n</details>\n\n")
	}
	if n := len(r.Missing); n > 0 {
		fmt.Printf("<details><summary>Parts without a matching print: %d, bought parts among them</summary>\n\n- %s\n\n</details>\n", n, list(r.Missing, "\n- "))
	}
}
