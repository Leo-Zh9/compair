package geomexec

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestArtifactAuditRepairsCorruptedDerivedFiles(t *testing.T) {
	bin, log, _ := cacheWorker(t)
	step := filepath.Join(t.TempDir(), "part.step")
	if err := os.WriteFile(step, []byte("immutable source"), 0o600); err != nil {
		t.Fatal(err)
	}
	r := &Runner{Bin: bin, CacheDir: t.TempDir()}
	want, dir, err := r.Extract(step)
	if err != nil {
		t.Fatal(err)
	}
	geom := want.Definitions[0].Geometry
	brep := filepath.Join(dir, "geom", geom+".brep")
	mesh := filepath.Join(dir, "mesh", geom+".glb")
	sidecar := filepath.Join(dir, artifactManifest)
	original, err := os.ReadFile(sidecar)
	if err != nil {
		t.Fatal(err)
	}
	var evidence artifactEvidence
	if err := json.Unmarshal(original, &evidence); err != nil || len(evidence.Files) != 3 {
		t.Fatalf("invalid artifact evidence: %v %v", evidence, err)
	}
	for _, file := range evidence.Files {
		actual, err := FileSHA256(filepath.Join(dir, file.Path))
		if err != nil || actual != file.SHA256 {
			t.Fatalf("not actual serialized bytes: %v %v", file, err)
		}
	}
	for _, corrupt := range []func() error{
		func() error { return os.WriteFile(brep, []byte("BREP"), 0o600) }, // same length; digest must catch
		func() error { return os.Remove(mesh) },
		func() error { return os.WriteFile(sidecar, []byte("{}"), 0o600) },
		func() error { return os.WriteFile(filepath.Join(dir, "unexpected"), []byte("extra"), 0o600) },
		func() error {
			if err := os.Remove(brep); err != nil {
				return err
			}
			return os.Symlink(mesh, brep)
		},
	} {
		if err := corrupt(); err != nil {
			t.Fatal(err)
		}
		got, same, err := r.Extract(step)
		if err != nil || same != dir || !reflect.DeepEqual(want, got) {
			t.Fatalf("corrupt artifact was not repaired: %v %v", got, err)
		}
		after, err := os.ReadFile(sidecar)
		if err != nil || string(after) != string(original) {
			t.Fatalf("repaired evidence differs: %s %v", after, err)
		}
	}
	b, err := os.ReadFile(log)
	if err != nil || strings.Count(string(b), "extract") != 6 {
		t.Fatalf("expected first and five repairs: %q %v", b, err)
	}
}

func TestArtifactAuditPreservesLegacyNamespaceAndDeadline(t *testing.T) {
	bin, _, _ := cacheWorker(t)
	step := filepath.Join(t.TempDir(), "part.step")
	if err := os.WriteFile(step, []byte("source"), 0o600); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	r := &Runner{Bin: bin, CacheDir: cache}
	e, dir, err := r.Extract(step)
	if err != nil {
		t.Fatal(err)
	}
	version, err := r.Version()
	if err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(cache, "extract", version, e.Source.SHA256)
	if err := os.MkdirAll(legacy, 0o700); err != nil {
		t.Fatal(err)
	}
	legacyFile := filepath.Join(legacy, "extraction.json")
	manifest, err := os.ReadFile(filepath.Join(dir, "extraction.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacyFile, manifest, 0o600); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(legacyFile)
	if err != nil {
		t.Fatal(err)
	}
	_, newDir, err := r.Extract(step)
	if err != nil || newDir == legacy {
		t.Fatalf("new audit reused legacy namespace: %v", err)
	}
	after, err := os.Stat(legacyFile)
	if err != nil || !os.SameFile(before, after) {
		t.Fatalf("legacy extraction replaced: %v", err)
	}
	r.Deadline = time.Now().Add(-time.Second)
	if _, _, err := r.Extract(step); err == nil {
		t.Fatal("expired deadline accepted unaudited artifact")
	}
	if _, err := os.Stat(filepath.Join(dir, artifactManifest)); err != nil {
		t.Fatalf("deadline removed valid cache: %v", err)
	}
}

func TestArtifactAuditRejectsOversizedSparseExtraction(t *testing.T) {
	bin, log, _ := cacheWorker(t)
	step := filepath.Join(t.TempDir(), "part.step")
	if err := os.WriteFile(step, []byte("source"), 0o600); err != nil {
		t.Fatal(err)
	}
	r := &Runner{Bin: bin, CacheDir: t.TempDir()}
	want, dir, err := r.Extract(step)
	if err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(dir, "extraction.json")
	if err := os.Truncate(manifest, maxExtractionManifestBytes+1); err != nil {
		t.Fatal(err)
	}
	if _, err := loadExtraction(dir, want.Source.SHA256); err == nil || !strings.Contains(err.Error(), "size") {
		t.Fatalf("oversized cached manifest was not rejected at size check: %v", err)
	}
	got, repaired, err := r.Extract(step)
	if err != nil || repaired != dir || !reflect.DeepEqual(want, got) {
		t.Fatalf("oversized entry was not rebuilt: %v %v", got, err)
	}
	b, err := os.ReadFile(log)
	if err != nil || strings.Count(string(b), "extract") != 2 {
		t.Fatalf("expected first extraction and one repair: %q %v", b, err)
	}
}
