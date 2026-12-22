package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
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

func TestTimeLimit(t *testing.T) {
	if args := os.Getenv("TEST_DATUM_ARGS"); args != "" { // the command under test
		os.Args = append([]string{"datum"}, strings.Split(args, " ")...)
		main()
		return
	}
	root := t.TempDir()
	tool := filepath.Join(root, "datum-geom")
	// The files hold one word. Reading "stuck" hangs, and so does every shape check.
	script := `#!/bin/sh
case $1 in
version) echo '{}' ;;
extract)
  shape=$(cat "$2")
  if [ "$shape" = stuck ]; then sleep 300; fi
  printf '{"format":"datum.extraction/1","roots":["d1"],"definitions":[{"key":"d1","name":"cover","kind":"part","geometry":"%s","props":{"volume":1}}]}' "$shape" > "$3/extraction.json" ;;
*) sleep 300 ;;
esac
`
	if err := os.WriteFile(tool, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	repo := filepath.Join(root, "repo")
	os.MkdirAll(filepath.Join(repo, "prints"), 0o755)
	git := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.invalid"}, args...)...)
		cmd.Dir = repo
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init", "-q")
	for _, shapes := range [][2]string{{"old", "old"}, {"new", "stuck"}} {
		for i, name := range []string{"a.step", "b.step", "prints/![x](y).stl"} {
			if err := os.WriteFile(filepath.Join(repo, name), []byte(shapes[i%2]), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		git("add", ".")
		git("commit", "-qm", "Next")
	}
	for _, c := range []struct {
		args, want string
		code       int
	}{
		{"git -time-limit 2s HEAD~ HEAD a.step", "| geometry inconclusive | `cover` | the shape check ran out of time", 0},
		{"git -time-limit 2s -json-output ../a.json HEAD~ HEAD a.step", "ran out of time", 0},
		{"reprint -stl prints -report ../a.json HEAD~ HEAD a.step", "| `cover` | the shape check ran out of time |", 0},
		{"reprint -stl prints -report ../a.json HEAD~ HEAD a.step", "\n- `prints/![x](y).stl`\n", 0},
		{"git -time-limit 2s HEAD~ HEAD b.step", "datum: reading head.step: ran out of time", 124},
		{"git -time-limit -1s HEAD~ HEAD b.step", "ran out of time", 124},
	} {
		cmd := exec.Command(os.Args[0], "-test.run=^TestTimeLimit$")
		cmd.Dir = repo
		cmd.Env = append(os.Environ(), "TEST_DATUM_ARGS="+c.args, "DATUM_GEOM="+tool, "DATUM_CACHE="+t.TempDir())
		out, err := cmd.CombinedOutput()
		if exit := (&exec.ExitError{}); err != nil && !errors.As(err, &exit) {
			t.Fatal(err)
		}
		if code := cmd.ProcessState.ExitCode(); code != c.code || !strings.Contains(string(out), c.want) {
			t.Errorf("%s: exit %d\n%s", c.args, code, out)
		}
	}
}
