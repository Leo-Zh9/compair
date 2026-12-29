// Package sample makes the reports of the public samples from what the geometry kernel answered about
// their parts. The answers are kept in the repository, so a test can make every report again in a moment
// and compare it with the published one.
package sample

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"regexp"

	"github.com/Leo-Zh9/compair/services/api/internal/diff"
	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
	"github.com/Leo-Zh9/compair/services/api/internal/graph"
	"github.com/Leo-Zh9/compair/services/api/internal/match"
)

// Record holds everything that a report is made from.
type Record struct {
	Algo  map[string]string `json:"algo"` // versions of the geometry algorithms
	Base  json.RawMessage   `json:"base"` // extractions
	Head  json.RawMessage   `json:"head"`
	Pairs []Pair            `json:"pairs"`
}

type Pair struct {
	Base string `json:"base"`
	Head string `json:"head"`
	diff.GeomResult
}

func Load(path string) (*Record, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		return nil, err
	}
	b, err := io.ReadAll(z)
	if err != nil {
		return nil, err
	}
	r := &Record{}
	return r, json.Unmarshal(b, r)
}

func (r *Record) Save(path string) error {
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	z, _ := gzip.NewWriterLevel(f, gzip.BestCompression)
	if _, err = z.Write(b); err == nil {
		err = z.Close()
	}
	if err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

var versions, entry = regexp.MustCompile(`(?s)ALGO_VERSIONS = \{(.*?)\}`), regexp.MustCompile(`"(\w+)": "(\d+)"`)

// Algo reads the versions that a report depends on from the geometry worker's limits.py.
func Algo(limits string) (map[string]string, error) {
	b, err := os.ReadFile(limits)
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, m := range entry.FindAllSubmatch(versions.Find(b), -1) {
		out[string(m[1])] = string(m[2])
	}
	delete(out, "interference") // no part of a comparison
	if out["extract"] == "" || out["equivalence"] == "" {
		return nil, fmt.Errorf("%s has no ALGO_VERSIONS", limits)
	}
	return out, nil
}

// Report compares the two revisions. Pairs that the record has no answer for go to kernel, and their
// answers are added. Without a kernel they are an error.
func (r *Record) Report(kernel diff.Equivalence) (*diff.Report, error) {
	var sides [2]*graph.Assembly
	for i, raw := range []json.RawMessage{r.Base, r.Head} {
		e, err := extraction.Parse(raw)
		if err != nil {
			return nil, err
		}
		if sides[i], err = graph.New(e); err != nil {
			return nil, err
		}
	}
	options, err := match.Preset("combined")
	if err != nil {
		return nil, err
	}
	return diff.Compute(sides[0], sides[1], match.Match(sides[0], sides[1], options), &answers{r, kernel})
}

type answers struct {
	*Record
	kernel diff.Equivalence
}

func (a *answers) Compare(pairs []diff.GeomPair) (map[diff.GeomPair]diff.GeomResult, error) {
	known, out := map[diff.GeomPair]diff.GeomResult{}, map[diff.GeomPair]diff.GeomResult{}
	for _, p := range a.Pairs {
		known[diff.GeomPair{Base: p.Base, Head: p.Head}] = p.GeomResult
	}
	var open []diff.GeomPair
	for _, p := range pairs {
		if _, ok := known[p]; !ok {
			open = append(open, p)
		}
	}
	if len(open) > 0 {
		if a.kernel == nil {
			return nil, fmt.Errorf("no answer for %d of %d pairs of parts", len(open), len(pairs))
		}
		more, err := a.kernel.Compare(open)
		if err != nil {
			return nil, err
		}
		for p, result := range more {
			known[p] = result
		}
	}
	a.Pairs = nil // only those that this report needs
	for _, p := range pairs {
		out[p] = known[p]
		a.Pairs = append(a.Pairs, Pair{p.Base, p.Head, known[p]})
	}
	return out, nil
}
