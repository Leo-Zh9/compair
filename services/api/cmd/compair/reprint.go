package main

import (
	"cmp"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"maps"
	"math"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Leo-Zh9/compair/services/api/internal/diff"
	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
	"github.com/Leo-Zh9/compair/services/api/internal/geomexec"
	"github.com/Leo-Zh9/compair/services/api/internal/report"
	"github.com/Leo-Zh9/compair/services/api/internal/stl"
)

// Shape tolerances for pre-filtering STL candidates against a STEP part.
// Changed candidate STLs are then verified surface-over-surface by compair-geom match-prints.
const (
	stlVolumeTol            = 0.02
	stlAreaTol              = 0.03
	defaultPrintMatchBudget = 5 * time.Minute
)

// prints is what the list of prints needs from the repository. The STL files are next to it, each under the
// name of its content in Git.
type prints struct {
	Dir        string
	Base       string // the commits, shortened
	Head       string
	BaseCommit string     `json:"base_commit,omitempty"`
	HeadCommit string     `json:"head_commit,omitempty"`
	Outside    bool       // the folder is not in the repository
	Before     int        // STL files in Base, when Head has none
	Files      []*stlFile // in Head
	Changed    []string   // everything in the folder that differs between the commits
}

type stlFile struct {
	Path, Blob string
	Shape      *stl.Shape // nil until it is measured, and when the file could not be read
	Error      string
	NotChecked string `json:"not_checked,omitempty"` // non-empty when readable check was skipped (e.g. "too large")
}

// What the STL files of a review may take on the disk. The comparisons need the rest.
const largestPrints = 8 << 30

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
			found = append(found, &stlFile{Path: path, Blob: about[strings.LastIndex(about, " ")+1:]})
		}
	}
	return found, err
}

// takePrints puts the STL files of the new commit into the folder out. Only this part needs the repository.
func takePrints(r1, r2, dir, out string) (*prints, error) {
	p := &prints{Dir: dir, Base: short(r1), Head: short(r2)}
	var err error
	if r1, err = gitCommit(r1); err != nil {
		return nil, err
	}
	if r2, err = gitCommit(r2); err != nil {
		return nil, err
	}
	p.BaseCommit, p.HeadCommit = r1, r2
	p.Files, err = listSTL(r2, dir)
	if errors.Is(err, errOutside) {
		p.Outside = true
		return p, nil
	}
	if err != nil {
		return nil, err
	}
	if len(p.Files) == 0 {
		before, err := listSTL(r1, dir)
		p.Before = len(before)
		return p, err
	}
	if p.Changed, err = changedSTL(r1, r2, dir); err != nil {
		return nil, err
	}
	changedSet := map[string]bool{}
	for _, path := range p.Changed {
		changedSet[path] = true
	}
	same := map[string][]*stlFile{}
	for _, f := range p.Files {
		same[f.Blob] = append(same[f.Blob], f)
	}
	var used atomic.Int64
	each(slices.Collect(maps.Values(same)), func(files []*stlFile) {
		shape, problem, notChecked := kept(files[0].Blob), "", ""
		needFile := shape == nil
		if !needFile {
			for _, f := range files {
				if changedSet[f.Path] {
					needFile = true
					break
				}
			}
		}
		if needFile && used.Load() > largestPrints {
			if shape == nil {
				problem = "the STL files are too large together"
			} else {
				notChecked = "the STL files are too large together"
			}
		} else if needFile {
			file := filepath.Join(out, files[0].Blob)
			if _, err := os.Stat(file); err != nil {
				if err := gitShow(r2, files[0].Path, file); err != nil {
					if shape == nil {
						problem = err.Error()
					} else {
						notChecked = cleanReason(err.Error())
					}
				} else if about, err := os.Stat(file); err == nil {
					used.Add(about.Size())
				}
			}
		}
		for _, f := range files {
			f.Shape, f.Error = shape, problem
			if notChecked != "" && changedSet[f.Path] {
				f.NotChecked = notChecked
			}
		}
	})
	return p, nil
}

// each runs do for every item, several at a time because Git LFS may have to load each one.
func each[T any](items []T, do func(T)) {
	var wait sync.WaitGroup
	slots := make(chan struct{}, 8)
	for _, item := range items {
		wait.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			do(item)
		})
	}
	wait.Wait()
}

// measure reads the STL files that takePrints left in the folder. The shapes are kept in the cache, so that the
// next STEP file in the same review does not read them again.
func (p *prints) measure(folder string) {
	each(p.Files, func(f *stlFile) {
		if f.Shape != nil || f.Error != "" || f.NotChecked != "" {
			return
		}
		if f.Shape = kept(f.Blob); f.Shape != nil {
			return
		}
		shape, err := stl.Read(filepath.Join(folder, f.Blob))
		if errors.Is(err, stl.ErrTooLarge) {
			f.NotChecked = "too large"
			f.Error = fmt.Sprintf("%s: %v", f.Path, err)
			return
		}
		if err == nil && shape.Triangles == 0 {
			err = errors.New("no triangles")
		}
		if err != nil {
			f.Error = fmt.Sprintf("%s: %v", f.Path, err)
			return
		}
		f.Shape = shape
		if err := keep(cached(f.Blob), shape); err != nil {
			fmt.Fprintln(os.Stderr, "compair: could not keep a shape for later:", err)
		}
	})
}

func cached(blob string) string {
	return filepath.Join(geomexec.New().CacheDir, "stl-2", blob+".json")
}

func kept(blob string) (shape *stl.Shape) {
	b, err := os.ReadFile(cached(blob))
	if err != nil || json.Unmarshal(b, &shape) != nil {
		return nil
	}
	return shape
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

// printsCmd is the first half of reprintCmd. It takes everything out of the repository that the second one needs.
func printsCmd(args []string) {
	fs := flag.NewFlagSet("prints", flag.ExitOnError)
	dir := fs.String("stl", "", "directory of STL files in the repository")
	out := fs.String("out", "", "a new folder for the STL files and the list of them")
	fs.Parse(args)
	if fs.NArg() != 2 || *dir == "" || *out == "" {
		fmt.Fprintln(os.Stderr, "usage: compair prints -stl DIR -out FOLDER REV1 REV2")
		os.Exit(2)
	}
	if err := os.Mkdir(*out, 0o755); err != nil {
		fail(err)
	}
	p, err := takePrints(fs.Arg(0), fs.Arg(1), *dir, *out)
	if err == nil {
		err = writeJSON(filepath.Join(*out, "prints.json"), p)
	}
	if err != nil {
		fail(err)
	}
}

// changedSTL returns paths inside dir whose content changed between r1 and r2.
// Rename detection runs across the whole repository so moves into dir (for example,
// renaming the STL folder itself) are recognized and pure renames (identical blob)
// are left out.
func changedSTL(r1, r2, dir string) ([]string, error) {
	prefixOut, err := exec.Command("git", "rev-parse", "--show-prefix").Output()
	if err != nil {
		return nil, fmt.Errorf("git rev-parse: %w", err)
	}
	cwdPrefix := strings.TrimSuffix(string(prefixOut), "\n")
	cwdBase := "."
	if cwdPrefix != "" {
		cwdBase = strings.TrimSuffix(cwdPrefix, "/")
	}
	repoDir := path.Clean(cwdPrefix + filepath.ToSlash(dir))
	tokens, err := gitNames("diff", "-z", "--raw", "-M", "--no-abbrev", r1, r2)
	if err != nil {
		return nil, err
	}
	var changed []string
	for i := 0; i < len(tokens); i++ {
		meta := tokens[i]
		if !strings.HasPrefix(meta, ":") {
			continue
		}
		fields := strings.Fields(meta[1:])
		if len(fields) < 5 {
			continue
		}
		oldBlob, newBlob, status := fields[2], fields[3], fields[4]
		var entryPath string
		if strings.HasPrefix(status, "R") || strings.HasPrefix(status, "C") {
			if i+2 >= len(tokens) {
				break
			}
			// tokens[i+1] is the old path, tokens[i+2] is the new path.
			entryPath = tokens[i+2]
			i += 2
		} else {
			if i+1 >= len(tokens) {
				break
			}
			entryPath = tokens[i+1]
			i++
		}
		if status == "D" {
			continue
		}
		// Pure renames keep the same blob; skip them without hiding C100 copies.
		if strings.HasPrefix(status, "R") && oldBlob == newBlob {
			continue
		}
		if repoDir == "." || entryPath == repoDir || strings.HasPrefix(entryPath, repoDir+"/") {
			relPath, err := filepath.Rel(filepath.FromSlash(cwdBase), filepath.FromSlash(entryPath))
			if err != nil {
				return nil, err
			}
			changed = append(changed, filepath.ToSlash(relPath))
		}
	}
	return changed, nil
}

// reprintStep describes one STEP pair in a combined multi-STEP print check.
// When Reason is non-empty, the STEP file was not compared and is disclosed
// rather than treated as explaining no STL changes.
type reprintStep struct {
	ID       string `json:"id,omitempty"`
	Name     string `json:"name,omitempty"`
	Report   string `json:"report,omitempty"`
	Base     string `json:"base,omitempty"`
	Head     string `json:"head,omitempty"`
	Reason   string `json:"reason,omitempty"`
	BasePath string `json:"base_path,omitempty"`
	HeadPath string `json:"head_path,omitempty"`
}

func readPrints(folder string) (*prints, error) {
	b, err := os.ReadFile(filepath.Join(folder, "prints.json"))
	if err != nil {
		return nil, err
	}
	var p *prints
	if err := json.Unmarshal(b, &p); err != nil {
		return nil, err
	}
	if p == nil {
		return nil, fmt.Errorf("%s: empty prints list", filepath.Join(folder, "prints.json"))
	}
	return p, nil
}

func cleanReason(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r < 0x20 || r == 0x7f || r == '`' || r == '|':
			b.WriteByte(' ')
		default:
			b.WriteRune(r)
		}
	}
	return strings.TrimSpace(b.String())
}

func readReprintSteps(path string) ([]reprintStep, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var steps []reprintStep
	if err := json.Unmarshal(b, &steps); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if len(steps) == 0 {
		return nil, fmt.Errorf("%s: no STEP files listed", path)
	}
	return steps, nil
}

// reprintCmd answers "which printed parts do I need to make again?" between two
// commits: STL files at REV2 whose shape matches a STEP part that changed or was
// added, plus the two kinds of drift between STEP and STL that show up on the way.
func reprintCmd(args []string) {
	fs := flag.NewFlagSet("reprint", flag.ExitOnError)
	dir := fs.String("stl", "", "directory of STL files in the repository")
	folder := fs.String("prints", "", "folder that compair prints made; the STEP files are then given as files")
	from := fs.String("report", "", "use this JSON report of the same comparison instead of repeating it")
	stepsFile := fs.String("steps", "", "JSON file listing STEP pairs (and any uncompared STEP files) for one combined check")
	incompleteOut := fs.String("incomplete-output", "", "write JSON map of step id to failure reason for any step that failed inside this check")
	jsonOut := fs.String("json-output", "", "also write the advisory print shortlist as JSON")
	fs.Parse(args)
	if *jsonOut != "" && *incompleteOut != "" && filepath.Clean(*jsonOut) == filepath.Clean(*incompleteOut) {
		fail(errors.New("shortlist and incomplete output paths must differ"))
	}
	var err error
	if *stepsFile != "" && *from == "" && *folder != "" && *dir == "" && fs.NArg() == 0 {
		var p *prints
		var steps []reprintStep
		if p, err = readPrints(*folder); err == nil {
			steps, err = readReprintSteps(*stepsFile)
		}
		if err == nil {
			err = p.listAll(*folder, steps, *incompleteOut, *jsonOut, true)
		}
	} else if *stepsFile != "" && *from == "" && *folder == "" && *dir != "" && fs.NArg() == 2 {
		r1, r2 := fs.Arg(0), fs.Arg(1)
		err = func() error {
			steps, err := readReprintSteps(*stepsFile)
			if err != nil {
				return err
			}
			out, err := os.MkdirTemp("", "compair-prints-")
			if err != nil {
				return err
			}
			defer os.RemoveAll(out)
			p, err := takePrints(r1, r2, *dir, out)
			if err != nil {
				return err
			}
			return p.listAll(out, steps, *incompleteOut, *jsonOut, false)
		}()
	} else if *stepsFile == "" && *folder != "" && *dir == "" && fs.NArg() == 2 {
		var p *prints
		if p, err = readPrints(*folder); err == nil {
			err = p.listAll(*folder, []reprintStep{{Report: *from, Base: fs.Arg(0), Head: fs.Arg(1)}}, "", *jsonOut, true)
		}
	} else if *stepsFile == "" && *folder == "" && *dir != "" && (fs.NArg() == 3 || fs.NArg() == 4) {
		r1, r2 := fs.Arg(0), fs.Arg(1)
		baseCommit, pinErr := gitCommit(r1)
		if pinErr != nil {
			fail(pinErr)
		}
		headCommit, pinErr := gitCommit(r2)
		if pinErr != nil {
			fail(pinErr)
		}
		err = withVersions(baseCommit, headCommit, fs.Arg(2), fs.Arg(fs.NArg()-1), func(base, head string) error {
			out, err := os.MkdirTemp(filepath.Dir(base), "prints-")
			if err != nil {
				return err
			}
			p, err := takePrints(baseCommit, headCommit, *dir, out)
			if err != nil {
				return err
			}
			p.Base, p.Head = short(r1), short(r2)
			return p.listAll(out, []reprintStep{{Report: *from, Base: base, Head: head, BasePath: fs.Arg(2), HeadPath: fs.Arg(fs.NArg() - 1)}}, "", *jsonOut, false)
		})
	} else {
		fmt.Fprintln(os.Stderr, "usage: compair reprint -stl DIR [-report FILE] [-json-output FILE] REV1 REV2 PATH [PATH_AT_REV2]\n"+
			"       compair reprint -prints FOLDER [-report FILE] [-json-output FILE] BASE.step HEAD.step\n"+
			"       compair reprint -prints FOLDER -steps MANIFEST.json [-incomplete-output FILE] [-json-output FILE]\n"+
			"       compair reprint -stl DIR -steps MANIFEST.json [-incomplete-output FILE] [-json-output FILE] REV1 REV2")
		os.Exit(2)
	}
	if err != nil {
		fail(err)
	}
	countRun()
}

// listAll prints one combined answer across all given STEP files.
func (p *prints) listAll(folder string, steps []reprintStep, incompleteOut, jsonOut string, staged bool) (err error) {
	var evidence *printShortlist
	if jsonOut != "" {
		evidence = newPrintShortlist(p, steps, staged)
		defer func() {
			if err == nil {
				evidence.pins(folder, p, steps)
				err = writeJSON(jsonOut, evidence)
			}
		}()
	}
	fmt.Printf("## Reprint list: %s → %s\n\n", p.Base, p.Head)
	if p.Outside {
		if evidence != nil {
			evidence.Reason = "print directory outside repository"
		}
		fmt.Printf("**No prints checked.** %s is not a folder in the repository.\n", report.Code(p.Dir))
		return nil
	}
	if len(p.Files) == 0 {
		if evidence != nil {
			evidence.Reason = "no head STL files"
		}
		hint := "Check the name of the folder."
		if p.Before > 0 {
			hint = fmt.Sprintf("It had %d in %s.", p.Before, p.Base)
		}
		fmt.Printf("**No prints checked.** %s holds no STL file in %s. %s\n", report.Code(p.Dir), p.Head, hint)
		return nil
	}

	var toCheck, uncompared []reprintStep
	var stepIndices []int
	for i, s := range steps {
		if s.Reason != "" {
			uncompared = append(uncompared, s)
		} else {
			toCheck = append(toCheck, s)
			stepIndices = append(stepIndices, i)
		}
	}
	formatUncompared := func() {
		if n := len(uncompared); n == 0 {
			return
		} else {
			items := make([]string, min(n, 10))
			for i, s := range uncompared[:len(items)] {
				name := s.Name
				if name == "" && s.Head != "" {
					name = filepath.Base(s.Head)
				}
				name = cmp.Or(name, "STEP file")
				items[i] = fmt.Sprintf("%s (%s)", report.Code(name), cleanReason(s.Reason))
			}
			more := ""
			if n > 10 {
				more = fmt.Sprintf(" and %d more", n-10)
			}
			fmt.Printf("**Incomplete print check.** Could not check parts from: %s%s.\n\n",
				strings.Join(items, ", "), more)
		}
	}
	if len(toCheck) == 0 {
		if evidence != nil {
			evidence.Reason = "no compared STEP pair"
		}
		fmt.Printf("**No prints checked.** No STEP file could be compared.\n\n")
		formatUncompared()
		return nil
	}

	p.measure(folder)
	stls := map[string]*stlFile{}
	var unread []string
	type notCheckedFile struct{ path, reason string }
	var notCheckedFiles []notCheckedFile
	for _, f := range p.Files {
		if f.NotChecked != "" {
			notCheckedFiles = append(notCheckedFiles, notCheckedFile{path: f.Path, reason: cleanReason(f.NotChecked)})
			continue
		}
		if f.Shape != nil {
			stls[f.Path] = f
			continue
		}
		if len(unread) == 0 { // the others mostly fail for the same reason
			fmt.Fprintln(os.Stderr, "compair:", f.Error)
		}
		unread = append(unread, f.Path)
	}
	if len(stls) == 0 && len(notCheckedFiles) == 0 {
		if evidence != nil {
			evidence.Reason = "no readable STL files"
		}
		fmt.Printf("**No prints checked.** None of the STL files in %s could be read (%d). They are damaged, or Git LFS could not load them.\n",
			report.Code(p.Dir), len(unread))
		return nil
	}
	changedInGit := map[string]bool{}
	for _, path := range p.Changed {
		changedInGit[path] = true
	}
	for _, path := range unread {
		delete(changedInGit, path) // whether it fits a part is not known
	}
	for _, nc := range notCheckedFiles {
		delete(changedInGit, nc.path)
	}
	// Open/non-watertight changed STLs have unreliable signed volume/area, so report
	// them as not checked directly rather than letting the size pre-filter hide them.
	for path, f := range stls {
		if changedInGit[path] && !f.Shape.Closed {
			notCheckedFiles = append(notCheckedFiles, notCheckedFile{path: path, reason: "has gaps"})
			delete(stls, path)
			delete(changedInGit, path)
		}
	}
	sort.Slice(notCheckedFiles, func(i, j int) bool { return notCheckedFiles[i].path < notCheckedFiles[j].path })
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

	multi := len(steps) > 1
	type line struct{ step, part, why, stls string }
	type pendingPart struct {
		label                    string
		name                     string
		why                      string
		brep                     string
		changedNow               []string
		unchanged                []string
		oldOnly                  []string
		hasAnyUnchg              bool
		step                     int
		definition, part, change string
		quantity                 int
	}
	files := func(paths []string) string {
		quoted := make([]string, len(paths))
		for i, p := range paths {
			quoted[i] = report.Code(p)
		}
		return strings.Join(quoted, ", ")
	}
	var matchedPrints, notProvenPrints, mirroredPrints, notCheckedPrints []line
	var unchangedPrints, stale, noSTL, unknown []line
	var pending []pendingPart
	var allGeomDirs []string
	seenGeomDir := map[string]bool{}
	var matchPairs []geomexec.PrintMatchPair
	seenPair := map[geomexec.PrintMatchKey]bool{}
	explained := map[string]bool{}
	incomplete := map[string]string{}
	comparedCount := 0
	var lastErr error
	for si, s := range toCheck {
		stepIndex := stepIndices[si]
		stepName := s.Name
		if stepName == "" && s.Head != "" {
			stepName = filepath.Base(s.Head)
		}
		label := report.Code(cmp.Or(stepName, "STEP file"))
		var done *diff.Report
		if s.Report != "" {
			b, err := os.ReadFile(s.Report)
			if err == nil {
				err = json.Unmarshal(b, &done)
			}
			if err != nil {
				if !multi {
					return err
				}
				fmt.Fprintln(os.Stderr, "compair:", err)
				lastErr = err
				reason := "the comparison report could not be read"
				if evidence != nil {
					evidence.Steps[stepIndex].Reason = reason
				}
				uncompared = append(uncompared, reprintStep{ID: s.ID, Name: s.Name, Head: s.Head, Reason: reason})
				if s.ID != "" {
					incomplete[s.ID] = reason
				}
				continue
			}
		}
		rep, ab, ah, geomDirs, err := runGraphs(s.Base, s.Head, "combined", time.Time{}, done)
		if err != nil {
			if !multi {
				return err
			}
			fmt.Fprintln(os.Stderr, "compair:", err)
			lastErr = err
			reason := "it failed"
			if errors.Is(err, geomexec.ErrTime) {
				reason = "ran out of time"
			}
			if evidence != nil {
				evidence.Steps[stepIndex].Reason = reason
			}
			uncompared = append(uncompared, reprintStep{ID: s.ID, Name: s.Name, Head: s.Head, Reason: reason})
			if s.ID != "" {
				incomplete[s.ID] = reason
			}
			continue
		}
		comparedCount++
		if evidence != nil {
			evidence.Steps[stepIndex].State = "compared"
			evidence.report(stepIndex, rep)
		}
		for _, gd := range geomDirs {
			if !seenGeomDir[gd] {
				seenGeomDir[gd] = true
				allGeomDirs = append(allGeomDirs, gd)
			}
		}

		q := ah.Quantities()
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
				unknown = append(unknown, line{label, report.Code(c.Name), why, files(hits)})
				evidence.add(stepIndex, c.Head, c.Name, q[c.Head], string(c.Category), "unknown", hits, why, nil)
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
			pp := pendingPart{label: label, name: name, why: why, brep: d.Geometry, step: stepIndex, definition: c.Head, part: d.Name, quantity: q[c.Head], change: string(c.Category)}
			for _, stlPath := range now {
				if changedInGit[stlPath] {
					pp.changedNow = append(pp.changedNow, stlPath)
					f := stls[stlPath]
					if f.Shape.Closed && d.Geometry != "" {
						k := geomexec.PrintMatchKey{Brep: d.Geometry, STLBlob: f.Blob}
						if !seenPair[k] {
							seenPair[k] = true
							matchPairs = append(matchPairs, geomexec.PrintMatchPair{
								Brep:    d.Geometry,
								STLPath: filepath.Join(folder, f.Blob),
								STLBlob: f.Blob,
							})
						}
					}
				} else {
					explained[stlPath] = true
					pp.unchanged = append(pp.unchanged, stlPath)
					pp.hasAnyUnchg = true
				}
			}
			if c.Category == diff.GeometryModified {
				for _, stlPath := range match(ab.Defs[c.Base].Props) {
					if _, present := slices.BinarySearch(now, stlPath); !present {
						explained[stlPath] = true
						pp.oldOnly = append(pp.oldOnly, stlPath)
					}
				}
			}
			pending = append(pending, pp)
		}
	}
	if comparedCount == 0 && lastErr != nil {
		return lastErr
	}
	if incompleteOut != "" && len(incomplete) > 0 {
		if err := writeJSON(incompleteOut, incomplete); err != nil {
			return err
		}
	}

	var matchResults map[geomexec.PrintMatchKey]geomexec.PrintMatchResult
	if len(matchPairs) > 0 {
		matcher := geomexec.New()
		matcher.Deadline = time.Now().Add(defaultPrintMatchBudget)
		var err error
		matchResults, err = matcher.MatchPrints(allGeomDirs, matchPairs)
		if evidence != nil {
			evidence.MatcherAlgorithm = matcher.PrintMatchVersion()
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "compair:", err)
		}
	}

	for _, pp := range pending {
		add := func(status string, paths []string, reason string, result *geomexec.PrintMatchResult) {
			evidence.add(pp.step, pp.definition, pp.part, pp.quantity, pp.change, status, paths, reason, result)
		}
		for _, stlPath := range pp.unchanged {
			unchangedPrints = append(unchangedPrints, line{pp.label, pp.name, pp.why, report.Code(stlPath)})
			add("unchanged_size_only", []string{stlPath}, pp.why, nil)
		}
		if len(pp.oldOnly) > 0 {
			stale = append(stale, line{pp.label, pp.name, "Size fits the previous revision only", files(pp.oldOnly)})
			add("possible_outdated_size_only", pp.oldOnly, "size fits previous revision only", nil)
		}
		covered := pp.hasAnyUnchg || len(pp.oldOnly) > 0
		for _, stlPath := range pp.changedNow {
			f := stls[stlPath]
			if !f.Shape.Closed {
				explained[stlPath] = true
				notCheckedPrints = append(notCheckedPrints, line{pp.label, pp.name, "not checked (has gaps)", report.Code(stlPath)})
				add("not_checked", []string{stlPath}, "has gaps", nil)
				continue
			}
			if pp.brep == "" {
				explained[stlPath] = true
				notCheckedPrints = append(notCheckedPrints, line{pp.label, pp.name, "not checked (no part geometry)", report.Code(stlPath)})
				add("not_checked", []string{stlPath}, "no part geometry", nil)
				continue
			}
			res, ok := matchResults[geomexec.PrintMatchKey{Brep: pp.brep, STLBlob: f.Blob}]
			if !ok {
				res = geomexec.PrintMatchResult{State: "not_checked", Reason: "no result"}
			}
			switch res.State {
			case "matched":
				if res.MaxMM == nil || math.IsNaN(*res.MaxMM) || math.IsInf(*res.MaxMM, 0) || *res.MaxMM < 0 || *res.MaxMM > geomexec.PrintMatchTolMM {
					explained[stlPath] = true
					notCheckedPrints = append(notCheckedPrints, line{pp.label, pp.name, "not checked (invalid match distance)", report.Code(stlPath)})
					add("not_checked", []string{stlPath}, "invalid match distance", nil)
					continue
				}
				explained[stlPath] = true
				covered = true
				dist := fmt.Sprintf("%.2f mm", *res.MaxMM)
				if *res.MaxMM > 0.145 {
					dist = fmt.Sprintf("%.4f mm", *res.MaxMM)
				}
				detail := fmt.Sprintf("%s; max %s (no checked point > 0.15 mm)", pp.why, dist)
				matchedPrints = append(matchedPrints, line{pp.label, pp.name, detail, report.Code(stlPath)})
				add("matched_sampled", []string{stlPath}, "no checked point exceeds threshold", &res)
			case "not_proven":
				explained[stlPath] = true
				covered = true
				why := "same size, not proven (small change or coarse export)"
				if res.Reason != "" {
					why = fmt.Sprintf("same size, not proven (%s)", cleanReason(res.Reason))
				}
				notProvenPrints = append(notProvenPrints, line{pp.label, pp.name, why, report.Code(stlPath)})
				add("not_proven", []string{stlPath}, why, &res)
			case "mirrored":
				explained[stlPath] = true
				mirroredPrints = append(mirroredPrints, line{pp.label, pp.name, "mirror image (does not match)", report.Code(stlPath)})
				add("mirrored", []string{stlPath}, "mirror image", &res)
			case "no_match":
				add("no_match", []string{stlPath}, "sampled surfaces did not match", &res)
				// Excluded from matches: leave STL unexplained unless another part matched it,
				// and leave the part uncovered unless another STL matched it.
			default:
				explained[stlPath] = true
				reason := cleanReason(res.Reason)
				if reason == "" {
					reason = "not checked"
				} else if reason == "timeout" {
					reason = "ran out of time"
				}
				notCheckedPrints = append(notCheckedPrints, line{pp.label, pp.name, "not checked (" + reason + ")", report.Code(stlPath)})
				add("not_checked", []string{stlPath}, reason, nil)
			}
		}
		if !covered {
			noSTL = append(noSTL, line{pp.label, pp.name, pp.why, ""})
			add("no_matching_candidate", nil, pp.why, nil)
		}
	}

	var unexplained []string
	for p := range changedInGit {
		if p != "" && strings.EqualFold(filepath.Ext(p), ".stl") && !explained[p] {
			unexplained = append(unexplained, p)
		}
	}
	sort.Strings(unexplained)
	if evidence != nil {
		evidence.Unexplained = append([]string{}, unexplained...)
		evidence.State = "completed_advisory"
		if len(uncompared)+len(unread)+len(notCheckedFiles)+len(notCheckedPrints)+len(unknown)+len(notProvenPrints) > 0 {
			evidence.State = "partial"
		}
		for _, nc := range notCheckedFiles {
			evidence.add(-1, "", "", 0, "", "not_checked", []string{nc.path}, nc.reason, nil)
		}
	}

	fmt.Printf("Candidates in %s are within %.0f%% of the STEP volume and %.0f%% of its surface area. Changed STL candidates are checked against the STEP surface; unchanged STL files are listed by size only. Compare the surfaces yourself before printing.\n\n",
		report.Code(p.Dir), stlVolumeTol*100, stlAreaTol*100)
	missing := "not printed, or the STL is missing"
	if n := len(unread); n > 0 {
		more := ""
		if n > 10 {
			more = fmt.Sprintf(" and %d more", n-10)
		}
		fmt.Printf("**%d of %d STL files could not be read.** They are damaged, or Git LFS could not load them: %s%s.\n\n",
			n, len(p.Files), files(unread[:min(n, 10)]), more)
		missing += ", or it could not be read"
	}
	formatUncompared()
	table := func(title string, ls []line, col string) {
		if len(ls) == 0 {
			return
		}
		if multi {
			fmt.Printf("**%s**\n\n| STEP | Part | Why | %s |\n|---|---|---|---|\n", title, col)
			for _, l := range ls {
				fmt.Printf("| %s | %s | %s | %s |\n", l.step, l.part, l.why, l.stls)
			}
		} else {
			fmt.Printf("**%s**\n\n| Part | Why | %s |\n|---|---|---|\n", title, col)
			for _, l := range ls {
				fmt.Printf("| %s | %s | %s |\n", l.part, l.why, l.stls)
			}
		}
		fmt.Println()
	}
	if len(matchedPrints) > 0 {
		fmt.Println("No checked point on these matched STLs is more than 0.15 mm from the part.")
		fmt.Println()
		table("Matches", matchedPrints, "STL")
	}
	table("Same size, not proven", notProvenPrints, "STL")
	table("Mirror image (does not match)", mirroredPrints, "STL")
	table("Not checked", notCheckedPrints, "STL")
	if len(notCheckedFiles) > 0 {
		if len(notCheckedPrints) == 0 {
			fmt.Printf("**Not checked**\n\n")
		}
		for _, nc := range notCheckedFiles {
			fmt.Printf("- %s (%s)\n", report.Code(nc.path), nc.reason)
		}
		fmt.Println()
	}
	table("Unchanged STL files to verify", unchangedPrints, "STL, unchanged")
	table("Possible outdated prints", stale, "STL")
	table("Changed parts with no matching STL ("+missing+")", noSTL, "STL")
	table("Not known (the part may or may not have changed)", unknown, "STL")
	if len(unexplained) > 0 {
		switch {
		case len(uncompared) > 0:
			fmt.Printf("**STL files changed in git with no matching part change in the compared STEP files** (some STEP files were not compared, so these may belong to them)\n\n")
		case multi:
			fmt.Printf("**STL files changed in git with no matching part change in the compared STEP files** (re-exported only, or the STEP was not updated)\n\n")
		default:
			fmt.Printf("**STL files changed in git with no matching part change in the STEP** (re-exported only, or the STEP was not updated)\n\n")
		}
		for _, p := range unexplained {
			fmt.Printf("- %s\n", report.Code(p))
		}
		fmt.Println()
	}
	if len(uncompared) == 0 && len(matchedPrints)+len(notProvenPrints)+len(mirroredPrints)+len(notCheckedPrints)+len(notCheckedFiles)+len(unchangedPrints)+len(stale)+len(noSTL)+len(unknown)+len(unexplained) == 0 {
		fmt.Println("No print to make again was found.")
	}
	return nil
}

func rel(a, b float64) float64 {
	m := math.Max(math.Abs(a), math.Abs(b))
	if m == 0 {
		return 0
	}
	return math.Abs(a-b) / m
}
