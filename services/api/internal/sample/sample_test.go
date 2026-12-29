package sample

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/Leo-Zh9/compair/services/api/internal/diff"
)

const root = "../../../../"

func read(t *testing.T, path string, into any) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, into); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
}

// The site shows stored reports. They have to be what this version of the engine says.
func TestPublishedReports(t *testing.T) {
	algo, err := Algo(root + "workers/geometry/compair_geom/limits.py")
	if err != nil {
		t.Fatal(err)
	}
	var samples []struct{ Name string }
	read(t, root+"site/scripts/samples.json", &samples)
	if len(samples) < 6 {
		t.Fatalf("%d samples", len(samples))
	}
	for _, s := range samples {
		if s.Name == "gantry-review" { // its parts have names from the fixtures, which .github/pr-guard keeps out of work/ branches
			continue
		}
		t.Run(s.Name, func(t *testing.T) {
			record, err := Load(filepath.Join("testdata", s.Name+".json.gz"))
			if err != nil {
				t.Fatalf("%v. Run `make samples`.", err)
			}
			if !maps.Equal(record.Algo, algo) {
				t.Fatalf("made with the geometry algorithms %v, now they are %v. Run `make samples`.", record.Algo, algo)
			}
			report, err := record.Report(nil)
			if err != nil {
				t.Fatalf("%v. Run `make samples`.", err)
			}
			b, err := json.Marshal(report)
			if err != nil {
				t.Fatal(err)
			}
			var now, published map[string]any
			if err := json.Unmarshal(b, &now); err != nil {
				t.Fatal(err)
			}
			read(t, root+"site/public/samples/"+s.Name+"/report.json", &published)
			for _, c := range published["changes"].([]any) {
				delete(c.(map[string]any), "occ") // where the site shows it
			}
			for _, key := range []string{"counts", "changes", "registration", "reframed_placements", "symmetric_spins",
				"bom", "geometry_bom", "impacted_assemblies", "undrawn", "remarks"} {
				if !reflect.DeepEqual(now[key], published[key]) {
					t.Errorf("%s differs from what the engine says now. Run `make samples`.", key)
				}
			}
		})
	}
}

type kernel func(diff.GeomPair) diff.GeomResult

func (k kernel) Compare(pairs []diff.GeomPair) (map[diff.GeomPair]diff.GeomResult, error) {
	out := map[diff.GeomPair]diff.GeomResult{}
	for _, p := range pairs {
		out[p] = k(p)
	}
	return out, nil
}

// The kernel can take many minutes, so it is only asked what the record cannot answer.
func TestAnswersAreKept(t *testing.T) {
	side := func(a, b string) json.RawMessage {
		return json.RawMessage(`{"format":"compair.extraction/1","roots":["r"],"definitions":[{"key":"r","name":"top","kind":"assembly"},` +
			`{"key":"a","name":"plate","kind":"part","geometry":"` + a + `"},{"key":"b","name":"bolt","kind":"part","geometry":"` + b + `"}],` +
			`"instances":[{"key":"i","parent":"r","child":"a","transform":[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]},` +
			`{"key":"j","parent":"r","child":"b","transform":[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]}]}`)
	}
	known := Pair{"a1", "a2", diff.GeomResult{State: "different"}}
	r := &Record{Base: side("a1", "b1"), Head: side("a2", "b2"), Pairs: []Pair{known, {"old", "gone", diff.GeomResult{}}}}
	if _, err := r.Report(nil); err == nil {
		t.Error("a pair without an answer was accepted")
	}
	var asked []diff.GeomPair
	report, err := r.Report(kernel(func(p diff.GeomPair) diff.GeomResult {
		asked = append(asked, p)
		return diff.GeomResult{State: "inconclusive"}
	}))
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(asked, []diff.GeomPair{{Base: "b1", Head: "b2"}}) {
		t.Errorf("asked for %v", asked)
	}
	if report.Counts[diff.GeometryModified] != 1 || report.Counts[diff.GeometryUnknown] != 1 {
		t.Errorf("%v", report.Counts)
	}
	path := filepath.Join(t.TempDir(), "a.json.gz")
	if err := r.Save(path); err != nil {
		t.Fatal(err)
	}
	again, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(again.Pairs) != 2 { // the one that no report needs is gone
		t.Errorf("%v", again.Pairs)
	}
	if _, err := again.Report(nil); err != nil {
		t.Error(err)
	}
}
