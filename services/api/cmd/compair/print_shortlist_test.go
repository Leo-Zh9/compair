package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Leo-Zh9/compair/services/api/internal/stl"
)

func TestShortlistPinBudgetAndPointer(t *testing.T) {
	file := filepath.Join(t.TempDir(), "actual.stl")
	write := func(data string) {
		t.Helper()
		if err := os.WriteFile(file, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("actual geometry bytes")
	budget := int64(1024)
	p, reason := pinShortlistFile(file, &budget)
	if p == nil || p.SHA256 != fmt.Sprintf("%x", sha256.Sum256([]byte("actual geometry bytes"))) || p.Bytes != 21 || reason != "" || budget != 1003 {
		t.Fatalf("pin: %+v %s", p, reason)
	}
	budget = 1
	if p, reason := pinShortlistFile(file, &budget); p != nil || reason != "pin read budget exceeded" || budget != 1 {
		t.Fatalf("budget: %+v %s", p, reason)
	}
	for _, prefix := range []string{"", " \n", "\ufeff", " \n\ufeff", "\ufeff \n\ufeff"} {
		write(prefix + "version https://git-lfs.github.com/spec/v1\noid sha256:1\nsize 3\n")
		budget = 1024
		if p, reason := pinShortlistFile(file, &budget); p != nil || reason != "unresolved Git LFS pointer" {
			t.Fatalf("pointer: %+v %s", p, reason)
		}
	}
	marker := "https://git-lfs.github.com/spec/v1"
	for _, data := range []string{
		"version" + strings.Repeat(" ", 4096) + marker,
		"version" + strings.Repeat(" ", 4096-len("version")-4) + marker,
		strings.Repeat(" ", 4096-3) + "version " + marker,
		strings.Repeat(" ", 4096-1) + "\ufeffversion " + marker,
		"version" + strings.Repeat(" ", 4096-len("version")-1) + "\u2003" + marker,
	} {
		write(data)
		budget = int64(len(data))
		if p, reason := pinShortlistFile(file, &budget); p != nil || reason != "unverified leading bytes" || budget != int64(len(data)-4096) {
			t.Fatalf("truncated marker: %+v %s budget=%d", p, reason, budget)
		}
	}
	for _, data := range []string{
		"version 1.0 " + strings.Repeat("mesh coordinates ", 300),
		"version https://example.com/geometry " + strings.Repeat("x", 4096),
		"versioning " + strings.Repeat("x", 4096),
		"solid ordinary " + marker + strings.Repeat("x", 4096),
		"version h " + strings.Repeat("x", 4096),
	} {
		write(data)
		budget = int64(len(data))
		if p, reason := pinShortlistFile(file, &budget); p == nil || reason != "" || p.Bytes != int64(len(data)) || p.SHA256 != fmt.Sprintf("%x", sha256.Sum256([]byte(data))) || budget != 0 {
			t.Fatalf("ordinary bytes: %+v %s budget=%d", p, reason, budget)
		}
	}

}

func TestShortlistStagedCacheDoesNotInventResolvedPins(t *testing.T) {
	folder := t.TempDir()
	blob := strings.Repeat("a", 40)
	p := &prints{Dir: "prints", Base: "base", Head: "head", Files: []*stlFile{
		{Path: "cached.stl", Blob: blob, Shape: &stl.Shape{Triangles: 12}},
		{Path: "bad.stl", Blob: "../secret", Shape: &stl.Shape{Triangles: 12}},
	}}
	steps := []reprintStep{{Name: "missing.step", Reason: "not compared"}}
	r := newPrintShortlist(p, steps, true)
	r.add(0, "d1", "part", 1, "geometry_modified", "unchanged_size_only", []string{"cached.stl", "bad.stl"}, "size only", nil)
	r.pins(folder, p, steps)
	if r.Source != "staged_manifest" || r.BaseCommit != "" || r.HeadCommit != "" || r.Steps[0].State != "not_checked" || r.Steps[0].Base != nil {
		t.Fatalf("legacy source: %+v", r)
	}
	if len(r.Files) != 2 || r.Files[0].GitBlob != "" || r.Files[0].Resolved != nil || r.Files[0].Reason != "invalid blob identifier" || r.Files[1].GitBlob != blob || r.Files[1].Resolved != nil || r.Files[1].Reason != "resolved bytes not staged" {
		t.Fatalf("invented pins: %+v", r.Files)
	}
}
