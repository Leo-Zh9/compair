// Command sample-report compares the two revisions of a public sample like `compair diff -format json`. It
// keeps the answers of the geometry kernel in RECORD and asks again only when the algorithms have changed.
// site/scripts/build-samples.sh runs it.
package main

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"

	"github.com/Leo-Zh9/compair/services/api/internal/diff"
	"github.com/Leo-Zh9/compair/services/api/internal/geomexec"
	"github.com/Leo-Zh9/compair/services/api/internal/sample"
)

func main() {
	if len(os.Args) != 5 {
		fmt.Fprintln(os.Stderr, "usage: sample-report BASE.step HEAD.step RECORD.json.gz LIMITS.py")
		os.Exit(2)
	}
	if err := run(os.Args[1], os.Args[2], os.Args[3], os.Args[4]); err != nil {
		fmt.Fprintln(os.Stderr, "sample-report:", err)
		os.Exit(1)
	}
}

func run(base, head, path, limits string) error {
	algo, err := sample.Algo(limits)
	if err != nil {
		return err
	}
	record := &sample.Record{}
	if old, err := sample.Load(path); err == nil && maps.Equal(old.Algo, algo) {
		record.Pairs = old.Pairs
	}
	record.Algo = algo
	g := geomexec.New()
	kernel := geomexec.Equivalence{R: g}
	for i, file := range []string{base, head} {
		_, dir, err := g.Extract(file)
		if err != nil {
			return err
		}
		b, err := os.ReadFile(filepath.Join(dir, "extraction.json"))
		if err != nil {
			return err
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(b, &fields); err != nil {
			return err
		}
		delete(fields, "timing_s") // differs in every run
		if b, err = json.Marshal(fields); err != nil {
			return err
		}
		*[]*json.RawMessage{&record.Base, &record.Head}[i] = b
		kernel.GeomDirs = append(kernel.GeomDirs, filepath.Join(dir, "geom"))
	}
	report, err := record.Report(saving{kernel, record, path})
	if err != nil {
		return err
	}
	if err := record.Save(path); err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(report)
}

// saving keeps the answers after every few pairs, so that a run that was stopped goes on where it was.
type saving struct {
	kernel diff.Equivalence
	record *sample.Record
	path   string
}

func (s saving) Compare(pairs []diff.GeomPair) (map[diff.GeomPair]diff.GeomResult, error) {
	out := map[diff.GeomPair]diff.GeomResult{}
	for some := range slices.Chunk(pairs, 4) {
		answers, err := s.kernel.Compare(some)
		if err != nil {
			return nil, err
		}
		for _, p := range some {
			out[p] = answers[p]
			s.record.Pairs = append(s.record.Pairs, sample.Pair{Base: p.Base, Head: p.Head, GeomResult: answers[p]})
		}
		if err := s.record.Save(s.path); err != nil {
			return nil, err
		}
	}
	return out, nil
}
