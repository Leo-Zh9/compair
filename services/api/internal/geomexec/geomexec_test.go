package geomexec

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// write creates an executable file and its folders.
func write(t *testing.T, path string) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\necho found\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestFindTool(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	built := write(t, filepath.Join(root, "datum/services/api/bin/datum"))
	installed := write(t, filepath.Join(root, "local/bin/datum"))
	link := filepath.Join(root, "local/bin/linked")
	if err := os.Symlink(built, link); err != nil {
		t.Fatal(err)
	}
	// A repository under review can hold any file, and the command runs inside it.
	reviewed := filepath.Join(root, "reviewed")
	write(t, filepath.Join(reviewed, "datum-geom"))
	write(t, filepath.Join(reviewed, "workers/geometry/.venv/bin/datum-geom"))
	copied := write(t, filepath.Join(reviewed, "tools/cad/bin/datum"))
	t.Chdir(reviewed)
	t.Setenv("DATUM_GEOM", "")

	if got := findTool(built); got != "datum-geom" {
		t.Errorf("before setup: got %q", got)
	}
	tool := write(t, filepath.Join(root, "datum/workers/geometry/.venv/bin/datum-geom"))
	for exe, want := range map[string]string{built: tool, link: tool, installed: "datum-geom", copied: "datum-geom", "": "datum-geom"} {
		if got := findTool(exe); got != want {
			t.Errorf("%q: got %q, want %q", exe, got, want)
		}
	}
	t.Setenv("DATUM_GEOM", "/elsewhere/datum-geom")
	if got := findTool(built); got != "/elsewhere/datum-geom" {
		t.Errorf("DATUM_GEOM did not win: got %q", got)
	}
}

func TestMissingToolSaysHowToFixIt(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "datum-geom")
	for _, path := range []string{"/nowhere", ".", ""} {
		t.Setenv("PATH", path)
		for _, bin := range []string{"datum-geom", "/nowhere/datum-geom"} {
			_, err := (&Runner{Bin: bin}).Version()
			if err == nil {
				t.Fatalf("PATH=%q: ran %s", path, bin)
			}
			for _, want := range []string{bin, "DATUM_GEOM", "make setup"} {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("PATH=%q: %q does not mention %s", path, err, want)
				}
			}
		}
	}
}
