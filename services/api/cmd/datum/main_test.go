package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestHydrateGitLFSLeavesRegularSTEPAlone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "model.step")
	want := "ISO-10303-21;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"
	if err := os.WriteFile(path, []byte(want), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := hydrateGitLFS(path, "base", "model.step"); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != want {
		t.Fatalf("regular STEP file changed: got %q, want %q", got, want)
	}
}

func TestHydrateGitLFSExpandsPointer(t *testing.T) {
	bin := t.TempDir()
	fakeGit := filepath.Join(bin, "git")
	script := "#!/bin/sh\n[ \"$1\" = lfs ] && [ \"$2\" = smudge ] || exit 2\ncat >/dev/null\nprintf 'hydrated STEP geometry\\n'\n"
	if err := os.WriteFile(fakeGit, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	path := filepath.Join(t.TempDir(), "model.step")
	pointer := gitLFSPointer + "oid sha256:0123456789abcdef\nsize 23\n"
	if err := os.WriteFile(path, []byte(pointer), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := hydrateGitLFS(path, "base", "model.step"); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "hydrated STEP geometry\n" {
		t.Fatalf("pointer was not expanded: got %q", got)
	}
}
