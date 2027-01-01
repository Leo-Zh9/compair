package main

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/binary"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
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
	if args := os.Getenv("TEST_COMPAIR_ARGS"); args != "" { // the command under test
		os.Args = append([]string{"compair"}, strings.Split(args, " ")...)
		main()
		return
	}
	root := t.TempDir()
	tool := filepath.Join(root, "compair-geom")
	// The files hold one word. Reading "stuck" hangs, and so does every shape check.
	script := `#!/bin/sh
case $1 in
version) echo '{}' ;;
extract)
  shape=$(cat "$2")
  if [ "$shape" = stuck ]; then sleep 300; fi
  if [ "$shape" = lost ]; then echo '{"error": {"code": "damaged", "message": "the file is cut off"}}'; exit 2; fi
  if [ "$shape" = pale ]; then pale='"damaged":true,'; shape=old; fi
  printf '{"format":"compair.extraction/1",%s"roots":["d1"],"definitions":[{"key":"d1","name":"cover","kind":"part","geometry":"%s","props":{"volume":1}}]}' "$pale" "$shape" > "$3/extraction.json" ;;
*) sleep 300 ;;
esac
`
	if err := os.WriteFile(tool, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	// Git LFS may be missing here. Every pointer stands for a file that holds "old".
	realGit, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	fakeGit := "#!/bin/sh\nif [ \"$1\" = lfs ]; then cat > /dev/null; printf old; else exec '" + realGit + "' \"$@\"; fi\n"
	if err := os.WriteFile(filepath.Join(root, "git"), []byte(fakeGit), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", root+string(os.PathListSeparator)+os.Getenv("PATH"))
	repo := filepath.Join(root, "repo")
	os.MkdirAll(filepath.Join(repo, "prints"), 0o755)
	os.MkdirAll(filepath.Join(repo, "drucke"), 0o755)
	git := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.invalid"}, args...)...)
		cmd.Dir = repo
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init", "-q")
	if err := os.WriteFile(filepath.Join(repo, "lfs.step"), []byte(gitLFSPointer+"oid sha256:0\nsize 3\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, texts := range [][3]string{{"old", "old", box(1, 1, 1)}, {"new", "stuck", box(9, 9, 9)}} {
		for i, name := range []string{"a.step", "b.step", "prints/![x](y).stl", "drucke/Gehäuse.STL"} {
			if err := os.WriteFile(filepath.Join(repo, name), []byte(texts[min(i, 2)]), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		git("add", ".")
		git("commit", "-qm", "Next")
	}
	for name, text := range map[string]string{"old.step": "old", "lost.step": "lost", "pale.step": "pale"} {
		if err := os.WriteFile(filepath.Join(repo, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	git("add", ".")
	git("commit", "-qm", "Damaged")
	git("tag", "damaged")
	git("checkout", "-q", "HEAD~")
	if err := os.WriteFile(filepath.Join(root, "lost.step"), []byte("lost"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"old", "new"} {
		os.Mkdir(filepath.Join(root, name), 0o755)
		if err := os.WriteFile(filepath.Join(root, name, "a.step"), []byte(name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		args, want string
		code       int
	}{
		{"diff -format jsno ../missing.step ../also-missing.step", "unsupported output format", 2},
		{"git -format yaml NOT_A_REV NOT_A_REV missing.step", "unsupported output format", 2},
		{"git -time-limit 2s HEAD~ HEAD a.step", "| shape inconclusive | `cover` | the shape check ran out of time", 0},
		{"git -time-limit 2s -json-output ../a.json HEAD~ HEAD a.step", "ran out of time", 0},
		{"reprint -stl prints -report ../a.json HEAD~ HEAD a.step", "| `cover` | the shape check ran out of time |", 0},
		{"reprint -stl prints -report ../a.json HEAD~ HEAD a.step", "\n- `prints/![x](y).stl`\n", 0},
		{"reprint -stl drucke -report ../a.json HEAD~ HEAD a.step", "\n- `drucke/Gehäuse.STL`\n", 0},
		{"reprint -stl prints HEAD~ HEAD lfs.step", "\n- `prints/![x](y).stl`\n", 0},
		{"diff -time-limit 2s -json-output ../b.json -revisions 0123456789abc,HEAD ../old/a.step ../new/a.step", "`a.step` (0123456789) → `a.step` (HEAD)", 0},
		{"reprint -stl prints -report ../b.json HEAD~ HEAD a.step", "| `cover` | the shape check ran out of time |", 0},
		{"git -time-limit 2s HEAD~ HEAD b.step", "compair: reading head.step: ran out of time", 124},
		{"git -time-limit -1s HEAD~ HEAD b.step", "ran out of time", 124},
		{"git damaged damaged old.step lost.step", "the new file is cut off\n", 66},
		{"git damaged damaged lost.step old.step", "the old file is cut off\n", 66},
		{"git damaged damaged old.step pale.step", "At least one STEP file is damaged.", 0},
		{"diff ../old/a.step ../lost.step", "the new file is cut off\n", 66},
		{"diff ../lost.step ../old/a.step", "the old file is cut off\n", 66},
		{"analyze ../lost.step", "lost.step: the file is cut off", 66},
	} {
		cmd := exec.Command(os.Args[0], "-test.run=^TestTimeLimit$")
		cmd.Dir = repo
		cmd.Env = append(os.Environ(), "TEST_COMPAIR_ARGS="+c.args, "COMPAIR_GEOM="+tool, "COMPAIR_CACHE="+t.TempDir())
		out, err := cmd.CombinedOutput()
		if exit := (&exec.ExitError{}); err != nil && !errors.As(err, &exit) {
			t.Fatal(err)
		}
		if code := cmd.ProcessState.ExitCode(); code != c.code || !strings.Contains(string(out), c.want) {
			t.Errorf("%s: exit %d\n%s", c.args, code, out)
		}
	}
	// Build the command for the format checks so testing's own PASS output
	// cannot be mistaken for part of the structured report.
	compair := filepath.Join(t.TempDir(), "compair")
	if runtime.GOOS == "windows" {
		compair += ".exe"
	}
	if out, err := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), "build", "-o", compair, ".").CombinedOutput(); err != nil {
		t.Fatalf("build compair: %v\n%s", err, out)
	}
	for _, format := range []string{"json", "csv"} {
		t.Run("output-success-"+format, func(t *testing.T) {
			cmd := exec.Command(compair, "diff", "-format", format, "../old/a.step", "../old/a.step")
			cmd.Dir = repo
			cmd.Env = append(os.Environ(), "COMPAIR_GEOM="+tool, "COMPAIR_CACHE="+t.TempDir())
			out, err := cmd.Output()
			if err != nil {
				t.Fatal(err)
			}
			if format == "json" {
				var report map[string]json.RawMessage
				if err := json.Unmarshal(out, &report); err != nil || report["changes"] == nil || report["counts"] == nil {
					t.Fatalf("invalid JSON report: %s (%v)", out, err)
				}
			} else {
				rows, err := csv.NewReader(bytes.NewReader(out)).ReadAll()
				if err != nil || len(rows) != 1 || strings.Join(rows[0], ",") != "category,level,component,field,before,after" {
					t.Fatalf("invalid CSV report: %q (%v)", out, err)
				}
			}
		})
	}
	// An output consumer which has already closed its read end must not get
	// a successful comparison or gate result from the command.
	for _, format := range []string{"md", "json", "csv"} {
		t.Run("broken-pipe-"+format, func(t *testing.T) {
			readEnd, writeEnd, err := os.Pipe()
			if err != nil {
				t.Fatal(err)
			}
			readEnd.Close()
			defer writeEnd.Close()
			cmd := exec.Command(compair, "diff", "-format", format, "../old/a.step", "../old/a.step")
			cmd.Dir = repo
			cmd.Env = append(os.Environ(), "COMPAIR_GEOM="+tool, "COMPAIR_CACHE="+t.TempDir())
			cmd.Stdout = writeEnd
			var stderr bytes.Buffer
			cmd.Stderr = &stderr
			if err := cmd.Run(); err == nil || cmd.ProcessState == nil || cmd.ProcessState.ExitCode() == 1 {
				t.Fatalf("expected output failure, got %v: %s", err, stderr.String())
			}
		})
	}

	// Linux provides a writer that returns ENOSPC without raising SIGPIPE.
	if runtime.GOOS == "linux" {
		for _, format := range []string{"md", "json", "csv"} {
			t.Run("output-failure-"+format, func(t *testing.T) {
				full, err := os.OpenFile("/dev/full", os.O_WRONLY, 0)
				if err != nil {
					t.Fatal(err)
				}
				defer full.Close()
				if _, err := full.Write([]byte("test")); err == nil {
					t.Fatal("/dev/full unexpectedly accepted a write")
				}
				cmd := exec.Command(compair, "diff", "-format", format, "../old/a.step", "../old/a.step")
				cmd.Dir = repo
				cmd.Env = append(os.Environ(), "COMPAIR_GEOM="+tool, "COMPAIR_CACHE="+t.TempDir())
				cmd.Stdout = full
				var stderr bytes.Buffer
				cmd.Stderr = &stderr
				if err := cmd.Run(); err == nil || cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 2 || !strings.Contains(stderr.String(), "compair: write") {
					t.Fatalf("expected report write failure, got %v: %s", err, stderr.String())
				}
			})
		}
	}
}

// box is a binary STL.
func box(a, b, c float32) string {
	corner := func(i int) [3]float32 {
		return [3]float32{a * float32(i>>2&1), b * float32(i>>1&1), c * float32(i&1)}
	}
	out := bytes.NewBuffer(make([]byte, 80))
	binary.Write(out, binary.LittleEndian, uint32(12))
	for _, q := range [][4]int{{0, 1, 3, 2}, {4, 6, 7, 5}, {0, 4, 5, 1}, {2, 3, 7, 6}, {0, 2, 6, 4}, {1, 5, 7, 3}} {
		for _, t := range [][3]int{{q[0], q[1], q[2]}, {q[0], q[2], q[3]}} {
			out.Write(make([]byte, 12))
			binary.Write(out, binary.LittleEndian, [3][3]float32{corner(t[0]), corner(t[1]), corner(t[2])})
			out.Write(make([]byte, 2))
		}
	}
	return out.String()
}

func TestReprint(t *testing.T) {
	if args := os.Getenv("TEST_COMPAIR_ARGS"); args != "" { // the command under test
		os.Args = append([]string{"compair"}, strings.Split(args, " ")...)
		main()
		return
	}
	root := t.TempDir()
	write := func(name, text string, mode os.FileMode) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(filepath.Join(root, name)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, name), []byte(text), mode); err != nil {
			t.Fatal(err)
		}
	}
	realGit, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	// The store has one file, "sha256:old". The log tells how often a file was asked for.
	write("bin/git", `#!/bin/sh
if [ "$1" != lfs ]; then exec '`+realGit+`' "$@"; fi
echo load >> '`+root+`/log'
if grep -q sha256:old; then cat '`+root+`/store'; else echo "object does not exist" >&2; exit 2; fi
`, 0o755)
	write("store", box(10, 10, 10), 0o644)
	// A STEP file holds the volume and the area of its part. A second one is not used, but a report can name it.
	write("bin/compair-geom", `#!/bin/sh
case $1 in
version) echo '{}' ;;
extract) printf '{"format":"compair.extraction/1","roots":["d1"],"definitions":[{"key":"d1","name":"cover","kind":"part","geometry":"g","props":{"volume":%s,"area":%s}},{"key":"d2","name":"lid","kind":"part","geometry":"h","props":{"volume":2000,"area":1000}}]}' $(cat "$2") > "$3/extraction.json" ;;
match-prints) python3 -c 'import json,sys
req=json.load(sys.stdin)
for p in req["pairs"]:
    print(json.dumps({"brep":p["brep"],"stl_blob":p["stl_blob"],"state":"matched","max_mm":0.02}), flush=True)
' ;;
esac
`, 0o755)
	t.Setenv("PATH", filepath.Join(root, "bin")+string(os.PathListSeparator)+os.Getenv("PATH"))
	old, now := box(10, 10, 10), box(10, 10, 20)
	lfs := func(id string) string { return gitLFSPointer + "oid sha256:" + id + "\nsize 684\n" }
	type files map[string]string // the prints; "a.step" is the part when it is not the usual one
	const limit = "Compare the surfaces yourself before printing."
	const stale, reprint, none = "**Possible outdated prints", "**Matches", "**Changed parts with no matching STL (not printed, or the STL is missing"
	for i, c := range []struct {
		name         string
		before, head files
		dir          string
		want, not    []string
		loads        int
		change       string // when it is not a changed shape
	}{
		{"unchanged", files{"a.stl": old}, files{"a.stl": old}, "", []string{stale, "| `prints/a.stl` |"}, []string{"could not be read"}, 0, ""},
		{"updated", files{"a.stl": old}, files{"a.stl": now}, "", []string{reprint, "| `prints/a.stl` |", "0.15 mm"}, []string{stale}, 0, ""},
		// As in the fixtures c15 (mirrored bracket) and c16 (hole moved), where the print has the old shape.
		{"edit that keeps volume and area", files{"a.stl": old}, files{"a.step": "1000.0 600", "a.stl": old}, "",
			[]string{"**Unchanged STL files to verify", "| `prints/a.stl` |", limit}, []string{"No reprint", stale, reprint}, 0, ""},
		{"both revisions have candidates", files{"old.stl": old, "new.stl": now}, files{"old.stl": old, "new.stl": now}, "",
			[]string{stale, "**Unchanged STL files to verify", "| `prints/old.stl` |", "| `prints/new.stl` |"}, []string{"No reprint"}, 0, ""},
		{"several close sizes", files{"exact.stl": now, "near.stl": box(10, 10, 19.9)}, files{"exact.stl": now, "near.stl": box(10, 10, 19.9)}, "",
			[]string{"**Unchanged STL files to verify", "| `prints/exact.stl` |", "| `prints/near.stl` |"}, []string{"No reprint"}, 0, ""},
		{"no clear answer", files{"a.stl": old}, files{"a.step": "1000.0 600", "a.stl": old}, "",
			[]string{limit, "**Not known (", "| `cover` | the shape check gave no clear answer | `prints/a.stl` |"}, []string{"No print to make"}, 0, `"category":"geometry_inconclusive","level":"definition","base":"d1","head":"d1"`},
		{"other name", files{"a.stl": old}, files{"a.step": "1000.0 600", "a.stl": old}, "", []string{limit, "\nNo print to make again was found.\n"}, []string{"**Not known"}, 0, `"category":"metadata_changed","level":"definition","base":"d1","head":"d1"`},
		{"two parts can be the one before", files{"a.stl": old}, files{"a.step": "1000.0 600", "a.stl": old, "b.stl": now}, "",
			[]string{limit, "**Not known (", "| `cover` | more than one plausible match; needs confirmation | `prints/a.stl`, `prints/b.stl` |"}, []string{"No print to make", "STL files changed in git"}, 0,
			`"category":"unresolved_identity","level":"definition","base":"d1","head":"d1","evidence":[{"base":"d1","head":"d1","score":0.9},{"base":"d1","head":"d2","score":0.9}]`},
		{"placement not matched", files{"a.stl": old}, files{"a.step": "1000.0 600", "a.stl": old}, "", []string{"\nNo print to make again was found.\n"}, []string{"**Not known"}, 0,
			`"category":"unresolved_identity","level":"instance","base":"e1","head":"e1"`},
		{"replaced by something else", files{"a.stl": old}, files{"a.stl": box(1, 2, 3)}, "", []string{none + ")**", "\n- `prints/a.stl`\n"}, []string{stale}, 0, ""},
		{"damaged", files{"a.stl": old, "b.stl": box(1, 2, 3)}, files{"a.stl": "solid", "b.stl": box(1, 2, 3)}, "",
			[]string{"**1 of 2 STL files could not be read.**", "Git LFS could not load them: `prints/a.stl`.", none + ", or it could not be read)**"}, []string{stale, "\n- `prints/a.stl`"}, 0, ""},
		{"in Git LFS", files{"a.stl": lfs("old"), "b.stl": lfs("old")}, files{"a.stl": lfs("old"), "b.stl": box(1, 2, 3)}, "", []string{stale}, []string{"could not be read"}, 1, ""},
		{"gone from the store", files{"a.stl": lfs("gone")}, files{"a.stl": lfs("gone")}, "", []string{"**No prints checked.** None of the STL files in `prints` could be read (1).", "object does not exist"}, []string{none, stale}, 2, ""},
		{"folder deleted", files{"a.stl": old}, files{}, "", []string{"`prints` holds no STL file in HEAD. It had 1 in HEAD~."}, []string{"Check the name"}, 0, ""},
		{"no such folder", files{"a.stl": old}, files{"a.stl": old}, "nope", []string{"`nope` holds no STL file in HEAD. Check the name of the folder."}, nil, 0, ""},
		{"outside", files{"a.stl": old}, files{"a.stl": old}, "../prints", []string{"**No prints checked.** `../prints` is not a folder in the repository."}, nil, 0, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			repo := filepath.Join("repos", fmt.Sprint(i))
			git := func(args ...string) {
				t.Helper()
				cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.invalid"}, args...)...)
				cmd.Dir = filepath.Join(root, repo)
				if out, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("git %v: %v\n%s", args, err, out)
				}
			}
			for n, prints := range []files{c.before, c.head} {
				write(repo+"/a.step", cmp.Or(prints["a.step"], []string{"1000 600", "2000 1000"}[n]), 0o644)
				if n == 0 {
					git("init", "-q")
				}
				os.RemoveAll(filepath.Join(root, repo, "prints"))
				for name, text := range prints {
					if name != "a.step" {
						write(repo+"/prints/"+name, text, 0o644)
					}
				}
				git("add", "-A")
				git("commit", "-qm", "Next")
			}
			write("log", "", 0o644)
			write("report.json", `{"changes":[{"name":"cover",`+cmp.Or(c.change, `"category":"geometry_modified","level":"definition","base":"d1","head":"d1"`)+`}]}`, 0o644)
			dir := c.dir
			if dir == "" {
				dir = "prints"
			}
			cache := t.TempDir()
			compair := func(folder, args string) ([]byte, error) {
				cmd := exec.Command(os.Args[0], "-test.run=^TestReprint$")
				cmd.Dir = folder
				cmd.Env = append(os.Environ(), "TEST_COMPAIR_ARGS="+args,
					"COMPAIR_GEOM="+filepath.Join(root, "bin/compair-geom"), "COMPAIR_CACHE="+cache)
				return cmd.CombinedOutput()
			}
			// As for two STEP files in one review. The second one gets files and has no repository.
			for _, files := range []bool{false, true} {
				options, folder := " -report "+filepath.Join(root, "report.json"), filepath.Join(root, repo)
				args := "reprint -stl " + dir + options + " HEAD~ HEAD a.step"
				if files {
					taken := t.TempDir()
					if said, err := compair(folder, "prints -stl "+dir+" -out "+taken+"/prints HEAD~ HEAD"); err != nil {
						t.Fatalf("%v\n%s", err, said)
					}
					write("base.step", "1000 600", 0o644)
					write("head.step", cmp.Or(c.head["a.step"], "2000 1000"), 0o644)
					args, folder = "reprint -prints "+taken+"/prints"+options+" "+root+"/base.step "+root+"/head.step", taken
				}
				out, err := compair(folder, args)
				if err != nil {
					t.Fatalf("%v\n%s", err, out)
				}
				for _, want := range c.want {
					if !strings.Contains(string(out), want) {
						t.Errorf("no %q in\n%s", want, out)
					}
				}
				for _, not := range c.not {
					if strings.Contains(string(out), not) {
						t.Errorf("%q in\n%s", not, out)
					}
				}
			}
			log, err := os.ReadFile(filepath.Join(root, "log"))
			if loads := strings.Count(string(log), "load"); err != nil || loads != c.loads {
				t.Errorf("asked Git LFS %d times, want %d", loads, c.loads)
			}
		})
	}
}

func TestReprintMultiStepAndRenames(t *testing.T) {
	if args := os.Getenv("TEST_COMPAIR_ARGS"); args != "" {
		os.Args = append([]string{"compair"}, strings.Split(args, " ")...)
		main()
		return
	}
	root := t.TempDir()
	write := func(name, text string, mode os.FileMode) string {
		t.Helper()
		full := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(text), mode); err != nil {
			t.Fatal(err)
		}
		return full
	}
	// A STEP file holds: volume area partName
	tool := write("bin/compair-geom", `#!/bin/sh
case $1 in
version) echo '{}' ;;
extract) read vol area name < "$2"; printf '{"format":"compair.extraction/1","roots":["d1"],"definitions":[{"key":"d1","name":"%s","kind":"part","geometry":"g","props":{"volume":%s,"area":%s}}]}' "$name" "$vol" "$area" > "$3/extraction.json" ;;
match-prints) python3 -c 'import json,sys
req=json.load(sys.stdin)
for p in req["pairs"]:
    print(json.dumps({"brep":p["brep"],"stl_blob":p["stl_blob"],"state":"matched","max_mm":0.03}), flush=True)
' ;;
esac
`, 0o755)
	cache := t.TempDir()
	compair := func(folder string, args ...string) string {
		t.Helper()
		cmd := exec.Command(os.Args[0], "-test.run=^TestReprintMultiStepAndRenames$")
		cmd.Dir = folder
		cmd.Env = append(os.Environ(), "TEST_COMPAIR_ARGS="+strings.Join(args, " "), "COMPAIR_GEOM="+tool, "COMPAIR_CACHE="+cache)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%v: %v\n%s", args, err, out)
		}
		return string(out)
	}
	initRepo := func(name string) (string, func(...string)) {
		dir := filepath.Join(root, name)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		git := func(args ...string) {
			t.Helper()
			cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.invalid"}, args...)...)
			cmd.Dir = dir
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git %v: %v\n%s", args, err, out)
			}
		}
		git("init", "-q")
		return dir, git
	}

	boxA0, boxA1 := box(10, 10, 10), box(10, 10, 20) // 1000/600 -> 2000/1000
	boxB0, boxB1 := box(20, 10, 10), box(20, 10, 15) // 2000/1000 -> 3000/1300

	t.Run("pure single-file rename", func(t *testing.T) {
		repo, git := initRepo("rename-file")
		write("rename-file/a.step", "1000 600 cover", 0o644)
		write("rename-file/prints/old name.stl", boxA0, 0o644)
		git("add", "-A")
		git("commit", "-qm", "base")
		if err := os.Rename(filepath.Join(repo, "prints/old name.stl"), filepath.Join(repo, "prints/new Gehäuse.stl")); err != nil {
			t.Fatal(err)
		}
		git("add", "-A")
		git("commit", "-qm", "rename")
		rep := write("rename-file-report.json", `{"changes":[]}`, 0o644)
		out := compair(repo, "reprint", "-stl", "prints", "-report", rep, "HEAD~", "HEAD", "a.step")
		if strings.Contains(out, "STL files changed in git") || strings.Contains(out, "new Gehäuse.stl") {
			t.Fatalf("pure rename should not be listed:\n%s", out)
		}
		if !strings.Contains(out, "No print to make again was found.") {
			t.Fatalf("expected no prints found:\n%s", out)
		}
	})

	t.Run("pure STL folder rename", func(t *testing.T) {
		repo, git := initRepo("rename-folder")
		write("rename-folder/a.step", "1000 600 cover", 0o644)
		write("rename-folder/prints/part one.stl", boxA0, 0o644)
		write("rename-folder/prints/Gehäuse.STL", boxB0, 0o644)
		git("add", "-A")
		git("commit", "-qm", "base")
		if err := os.Rename(filepath.Join(repo, "prints"), filepath.Join(repo, "stls")); err != nil {
			t.Fatal(err)
		}
		git("add", "-A")
		git("commit", "-qm", "move folder")
		rep := write("rename-folder-report.json", `{"changes":[]}`, 0o644)
		out := compair(repo, "reprint", "-stl", "stls", "-report", rep, "HEAD~", "HEAD", "a.step")
		if strings.Contains(out, "STL files changed in git") || strings.Contains(out, "part one.stl") || strings.Contains(out, "Gehäuse.STL") {
			t.Fatalf("pure folder rename should not be listed:\n%s", out)
		}
		if !strings.Contains(out, "No print to make again was found.") {
			t.Fatalf("expected no prints found:\n%s", out)
		}
	})

	t.Run("modified rename is still checked", func(t *testing.T) {
		repo, git := initRepo("rename-modified")
		// Give base and renamed files a shared padding header (80-byte STL header is ignored by geometry)
		// or change a small fraction of vertices so git detects R0xx (content modified).
		var asciiOld, asciiNew strings.Builder
		asciiOld.WriteString("solid part\n")
		asciiNew.WriteString("solid part\n")
		for i := range 40 {
			fmt.Fprintf(&asciiOld, "facet normal 0 0 1\nouter loop\nvertex %d 0 0\nvertex %d 1 0\nvertex %d 0 1\nendloop\nendfacet\n", i, i, i)
			v := i
			if i == 0 {
				v = 99
			}
			fmt.Fprintf(&asciiNew, "facet normal 0 0 1\nouter loop\nvertex %d 0 0\nvertex %d 1 0\nvertex %d 0 1\nendloop\nendfacet\n", v, v, v)
		}
		asciiOld.WriteString("endsolid part\n")
		asciiNew.WriteString("endsolid part\n")
		write("rename-modified/a.step", "1000 600 cover", 0o644)
		write("rename-modified/prints/old.stl", asciiOld.String(), 0o644)
		git("add", "-A")
		git("commit", "-qm", "base")
		os.Remove(filepath.Join(repo, "prints/old.stl"))
		write("rename-modified/stls/new.stl", asciiNew.String(), 0o644)
		git("add", "-A")
		git("commit", "-qm", "rename and edit")
		// Confirm git actually treats this as a modified rename (R0xx).
		diffCmd := exec.Command("git", "diff", "--name-status", "-M", "HEAD~", "HEAD")
		diffCmd.Dir = repo
		diffOut, err := diffCmd.CombinedOutput()
		if err != nil || !strings.Contains(string(diffOut), "R0") {
			t.Fatalf("expected R0xx rename in git diff, got err=%v out=%s", err, diffOut)
		}
		rep := write("rename-modified-report.json", `{"changes":[]}`, 0o644)
		out := compair(repo, "reprint", "-stl", "stls", "-report", rep, "HEAD~", "HEAD", "a.step")
		if !strings.Contains(out, "- `stls/new.stl`") {
			t.Fatalf("modified rename should still be listed:\n%s", out)
		}
	})

	t.Run("two STEP files combined, single STEP unchanged format, and partial failure disclosure", func(t *testing.T) {
		repo, git := initRepo("multi-step")
		write("multi-step/a.step", "1000 600 cover", 0o644)
		write("multi-step/b.step", "2000 1000 bracket", 0o644)
		write("multi-step/prints/cover.stl", boxA0, 0o644)
		write("multi-step/prints/bracket.stl", boxB0, 0o644)
		git("add", "-A")
		git("commit", "-qm", "base")
		write("multi-step/a.step", "2000 1000 cover", 0o644)
		write("multi-step/b.step", "3000 1300 bracket", 0o644)
		write("multi-step/prints/cover.stl", boxA1, 0o644)
		write("multi-step/prints/bracket.stl", boxB1, 0o644)
		git("add", "-A")
		git("commit", "-qm", "head")

		taken := filepath.Join(t.TempDir(), "prints")
		compair(repo, "prints", "-stl", "prints", "-out", taken, "HEAD~", "HEAD")
		aBase := write("multi/a-base.step", "1000 600 cover", 0o644)
		aHead := write("multi/a-head.step", "2000 1000 cover", 0o644)
		bBase := write("multi/b-base.step", "2000 1000 bracket", 0o644)
		bHead := write("multi/b-head.step", "3000 1300 bracket", 0o644)
		aRep := write("multi/a.json", `{"changes":[{"name":"cover","category":"geometry_modified","level":"definition","base":"d1","head":"d1"}]}`, 0o644)
		bRep := write("multi/b.json", `{"changes":[{"name":"bracket","category":"geometry_modified","level":"definition","base":"d1","head":"d1"}]}`, 0o644)

		// Combined two-STEP check via -prints -steps: ONE list, zero false unexplained STLs.
		manifestBytes, _ := json.Marshal([]reprintStep{
			{Name: "a.step", Report: aRep, Base: aBase, Head: aHead},
			{Name: "b.step", Report: bRep, Base: bBase, Head: bHead},
		})
		manifest := write("multi/steps.json", string(manifestBytes), 0o644)
		out := compair(root, "reprint", "-prints", taken, "-steps", manifest)
		if count := strings.Count(out, "## Reprint list:"); count != 1 {
			t.Fatalf("expected 1 Reprint list heading, got %d:\n%s", count, out)
		}
		for _, want := range []string{
			"**Matches**",
			"No checked point on these matched STLs is more than 0.15 mm from the part.",
			"| STEP | Part | Why | STL |",
			"| `a.step` | `cover` (×1) | shape changed; max 0.03 mm (no checked point > 0.15 mm) | `prints/cover.stl` |",
			"| `b.step` | `bracket` (×1) | shape changed; max 0.03 mm (no checked point > 0.15 mm) | `prints/bracket.stl` |",
		} {
			if !strings.Contains(out, want) {
				t.Errorf("missing %q in:\n%s", want, out)
			}
		}
		if strings.Contains(out, "STL files changed in git") || strings.Contains(out, "No reprint") {
			t.Errorf("unexpected unexplained or banned wording in:\n%s", out)
		}

		// Also verify -stl -steps works identically.
		outGit := compair(repo, "reprint", "-stl", "prints", "-steps", manifest, "HEAD~", "HEAD")
		if outGit != out {
			t.Errorf("-stl -steps output differed from -prints -steps:\n--- git ---\n%s\n--- prints ---\n%s", outGit, out)
		}

		// Single STEP file keeps exact legacy format (no STEP column).
		single := compair(root, "reprint", "-prints", taken, "-report", aRep, aBase, aHead)
		if !strings.Contains(single, "| Part | Why | STL |") || strings.Contains(single, "| STEP |") {
			t.Errorf("single-STEP output format changed:\n%s", single)
		}
		if !strings.Contains(single, "**STL files changed in git with no matching part change in the STEP**") {
			t.Errorf("single-STEP unexplained wording changed:\n%s", single)
		}

		// Partial failure: b.step not compared -> disclose it honestly!
		partialBytes, _ := json.Marshal([]reprintStep{
			{Name: "a.step", Report: aRep, Base: aBase, Head: aHead},
			{Name: "b.step", Reason: "ran out of time"},
		})
		partial := write("multi/partial.json", string(partialBytes), 0o644)
		outPartial := compair(root, "reprint", "-prints", taken, "-steps", partial)
		for _, want := range []string{
			"**Incomplete print check.** Could not check parts from: `b.step` (ran out of time).",
			"some STEP files were not compared, so these may belong to them",
			"- `prints/bracket.stl`",
		} {
			if !strings.Contains(outPartial, want) {
				t.Errorf("missing %q in partial output:\n%s", want, outPartial)
			}
		}

		// Internal failure inside listAll() (unreadable report) + -incomplete-output + reason sanitization + empty name fallback.
		badRepBytes, _ := json.Marshal([]reprintStep{
			{ID: "0", Name: "a.step", Report: aRep, Base: aBase, Head: aHead},
			{ID: "1", Name: "b.step", Report: filepath.Join(root, "multi/missing.json"), Base: bBase, Head: bHead},
			{ID: "2", Reason: "bad\t`reason`\nline"},
		})
		badRepManifest := write("multi/bad-report.json", string(badRepBytes), 0o644)
		incompleteFile := filepath.Join(root, "multi/incomplete.json")
		outBadRep := compair(root, "reprint", "-prints", taken, "-steps", badRepManifest, "-incomplete-output", incompleteFile)
		for _, want := range []string{
			"`b.step` (the comparison report could not be read)",
			"`STEP file` (bad  reason  line)",
		} {
			if !strings.Contains(outBadRep, want) {
				t.Errorf("missing %q in internal-failure output:\n%s", want, outBadRep)
			}
		}
		incData, err := os.ReadFile(incompleteFile)
		if err != nil {
			t.Fatalf("expected incomplete output file: %v", err)
		}
		var incMap map[string]string
		if err := json.Unmarshal(incData, &incMap); err != nil {
			t.Fatalf("invalid incomplete JSON %q: %v", incData, err)
		}
		if incMap["1"] != "the comparison report could not be read" || len(incMap) != 1 {
			t.Fatalf("unexpected incomplete map: %#v", incMap)
		}

		// prints.json holding null fails cleanly instead of panicking.
		nullDir := t.TempDir()
		if err := os.WriteFile(filepath.Join(nullDir, "prints.json"), []byte("null"), 0o644); err != nil {
			t.Fatal(err)
		}
		nullCmd := exec.Command(os.Args[0], "-test.run=^TestReprintMultiStepAndRenames$")
		nullCmd.Dir = root
		nullCmd.Env = append(os.Environ(), "TEST_COMPAIR_ARGS=reprint -prints "+nullDir+" -steps "+manifest, "COMPAIR_GEOM="+tool, "COMPAIR_CACHE="+cache)
		if outNull, err := nullCmd.CombinedOutput(); err == nil || !strings.Contains(string(outNull), "empty prints list") {
			t.Fatalf("expected empty prints list error for null prints.json, got err=%v out=%s", err, outNull)
		}
	})

	t.Run("changedSTL subdirectories, normalization, D, T, and C100", func(t *testing.T) {
		repo, git := initRepo("changed-stl-edges")
		write("changed-stl-edges/prints/keep.stl", boxA0, 0o644)
		write("changed-stl-edges/prints/del.stl", boxB0, 0o644)
		write("changed-stl-edges/prints/type.stl", boxA0, 0o644)
		write("changed-stl-edges/sub/prints/sub.stl", boxA0, 0o644)
		write("changed-stl-edges/sub/a.step", "1000 600 cover", 0o644)
		git("add", "-A")
		git("commit", "-qm", "base")

		// Enable copies detection to confirm C100 copies are NOT skipped as pure renames.
		git("config", "diff.renames", "copies")
		os.Remove(filepath.Join(repo, "prints/del.stl"))
		os.Remove(filepath.Join(repo, "prints/type.stl"))
		if err := os.Symlink("keep.stl", filepath.Join(repo, "prints/type.stl")); err != nil {
			t.Fatal(err)
		}
		write("changed-stl-edges/prints/copy.stl", boxA0, 0o644)
		write("changed-stl-edges/sub/prints/sub.stl", boxA1, 0o644)
		git("add", "-A")
		git("commit", "-qm", "edges")

		origWD, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { os.Chdir(origWD) })

		// From repo root with ./prints/ normalization: del.stl (D) omitted, type.stl (T) and copy.stl (C100) included.
		if err := os.Chdir(repo); err != nil {
			t.Fatal(err)
		}
		gotRoot, err := changedSTL("HEAD~", "HEAD", "./prints/")
		if err != nil {
			t.Fatal(err)
		}
		wantRoot := strings.Join([]string{"prints/copy.stl", "prints/type.stl"}, ",")
		if strings.Join(gotRoot, ",") != wantRoot {
			t.Fatalf("root ./prints/: got %v, want [%s]", gotRoot, wantRoot)
		}

		// From subdir with ../prints and prints: paths match listSTL() cwd-relative form.
		if err := os.Chdir(filepath.Join(repo, "sub")); err != nil {
			t.Fatal(err)
		}
		gotParent, err := changedSTL("HEAD~", "HEAD", "../prints")
		if err != nil {
			t.Fatal(err)
		}
		wantParent := strings.Join([]string{"../prints/copy.stl", "../prints/type.stl"}, ",")
		if strings.Join(gotParent, ",") != wantParent {
			t.Fatalf("sub ../prints: got %v, want [%s]", gotParent, wantParent)
		}
		gotLocal, err := changedSTL("HEAD~", "HEAD", "prints")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Join(gotLocal, ",") != "prints/sub.stl" {
			t.Fatalf("sub prints: got %v, want [prints/sub.stl]", gotLocal)
		}
	})
}

func openBox(a, b, c float32) string {
	corner := func(i int) [3]float32 {
		return [3]float32{a * float32(i>>2&1), b * float32(i>>1&1), c * float32(i&1)}
	}
	out := bytes.NewBuffer(make([]byte, 80))
	binary.Write(out, binary.LittleEndian, uint32(11))
	count := 0
	for _, q := range [][4]int{{0, 1, 3, 2}, {4, 6, 7, 5}, {0, 4, 5, 1}, {2, 3, 7, 6}, {0, 2, 6, 4}, {1, 5, 7, 3}} {
		for _, t := range [][3]int{{q[0], q[1], q[2]}, {q[0], q[2], q[3]}} {
			if count == 11 {
				break
			}
			out.Write(make([]byte, 12))
			binary.Write(out, binary.LittleEndian, [3][3]float32{corner(t[0]), corner(t[1]), corner(t[2])})
			out.Write(make([]byte, 2))
			count++
		}
	}
	return out.String()
}

func TestReprintSurfaceMatchVerdicts(t *testing.T) {
	if args := os.Getenv("TEST_COMPAIR_ARGS"); args != "" {
		os.Args = append([]string{"compair"}, strings.Split(args, " ")...)
		main()
		return
	}
	root := t.TempDir()
	write := func(name, text string, mode os.FileMode) string {
		t.Helper()
		full := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(text), mode); err != nil {
			t.Fatal(err)
		}
		return full
	}
	logFile := write("match.log", "", 0o644)
	// Mock compair-geom: returns verdicts from MOCK_VERDICT (JSON) and logs each match-prints call.
	tool := write("bin/compair-geom", `#!/bin/sh
case $1 in
version) echo '{}' ;;
extract) read vol area name brep < "$2"; printf '{"format":"compair.extraction/1","roots":["d1"],"definitions":[{"key":"d1","name":"%s","kind":"part","geometry":"%s","props":{"volume":%s,"area":%s}}]}' "$name" "$brep" "$vol" "$area" > "$3/extraction.json" ;;
match-prints)
  echo called >> '`+logFile+`'
  if [ "$MOCK_MODE" = "error" ]; then echo "boom" >&2; exit 2; fi
  python3 -c 'import json,os,sys
req=json.load(sys.stdin)
verdict=json.loads(os.environ["MOCK_VERDICT"])
for p in req["pairs"]:
    out={"brep":p["brep"],"stl_blob":p["stl_blob"],**verdict}
    print(json.dumps(out), flush=True)
' ;;
esac
`, 0o755)

	setupRepo := func(name string, headSTL string) (string, string) {
		t.Helper()
		repo := filepath.Join(root, name)
		os.MkdirAll(repo, 0o755)
		git := func(args ...string) {
			t.Helper()
			cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.invalid"}, args...)...)
			cmd.Dir = repo
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git %v: %v\n%s", args, err, out)
			}
		}
		write(name+"/a.step", "1000 600 bracket sha-base", 0o644)
		write(name+"/prints/bracket.stl", box(10, 10, 10), 0o644)
		git("init", "-q")
		git("add", "-A")
		git("commit", "-qm", "base")
		write(name+"/a.step", "2000 1000 bracket sha-head", 0o644)
		write(name+"/prints/bracket.stl", headSTL, 0o644)
		git("add", "-A")
		git("commit", "-qm", "head")
		rep := write(name+"-report.json", `{"changes":[{"name":"bracket","category":"geometry_modified","level":"definition","base":"d1","head":"d1"}]}`, 0o644)
		return repo, rep
	}

	run := func(repo, cache, rep, mode, verdict string, jsonPath ...string) string {
		t.Helper()
		cmd := exec.Command(os.Args[0], "-test.run=^TestReprintSurfaceMatchVerdicts$")
		cmd.Dir = repo
		args := "reprint -stl prints -report " + rep
		if len(jsonPath) > 0 {
			args += " -json-output " + jsonPath[0]
		}
		cmd.Env = append(os.Environ(),
			"TEST_COMPAIR_ARGS="+args+" HEAD~ HEAD a.step",
			"COMPAIR_GEOM="+tool,
			"COMPAIR_CACHE="+cache,
			"MOCK_MODE="+mode,
			"MOCK_VERDICT="+verdict,
		)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("compair failed: %v\n%s", err, out)
		}
		return string(out)
	}

	boxNow := box(10, 10, 20)
	t.Run("structured shortlist preserves Markdown and pins the actual files", func(t *testing.T) {
		repo, rep := setupRepo("structured", boxNow)
		cache := t.TempDir()
		verdict := `{"state":"matched","max_mm":0.04}`
		original := run(repo, cache, rep, "", verdict)
		first, second := filepath.Join(root, "shortlist-one.json"), filepath.Join(root, "shortlist-two.json")
		if out := run(repo, cache, rep, "", verdict, first); out != original {
			t.Fatalf("Markdown changed:\n%s\n%s", original, out)
		}
		run(repo, cache, rep, "", verdict, second)
		read := func(path string) []byte {
			b, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			return b
		}
		if !bytes.Equal(read(first), read(second)) {
			t.Fatal("shortlist output is not deterministic")
		}
		var report printShortlist
		if err := json.Unmarshal(read(first), &report); err != nil {
			t.Fatal(err)
		}
		if report.Format != "compair.print-shortlist/1" || report.State != "completed_advisory" || report.Scope != "size_filtered_advisory" || report.Source != "git_inventory" {
			t.Fatalf("unexpected scope: %+v", report)
		}
		git := func(rev string) string {
			cmd := exec.Command("git", "rev-parse", rev)
			cmd.Dir = repo
			out, err := cmd.Output()
			if err != nil {
				t.Fatal(err)
			}
			return strings.TrimSpace(string(out))
		}
		if report.BaseCommit != git("HEAD~") || report.HeadCommit != git("HEAD") {
			t.Fatal("commit pins do not identify Git revisions")
		}
		if len(report.Steps) != 1 || report.Steps[0].ReportSource != "supplied_unverified" || report.Steps[0].EvidenceSHA256 == "" || report.Steps[0].BasePath != "a.step" || report.Steps[0].HeadPath != "a.step" {
			t.Fatalf("step identity: %+v", report.Steps)
		}
		pin := func(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
		if report.Steps[0].Base == nil || report.Steps[0].Base.SHA256 != pin([]byte("1000 600 bracket sha-base")) || report.Steps[0].Head == nil || report.Steps[0].Head.SHA256 != pin([]byte("2000 1000 bracket sha-head")) || report.Steps[0].Report == nil || report.Steps[0].Report.SHA256 != pin(read(rep)) {
			t.Fatal("STEP or supplied-report bytes not pinned")
		}
		if len(report.Files) != 1 || report.Files[0].GitBlob != git("HEAD:prints/bracket.stl") || report.Files[0].Resolved == nil || report.Files[0].Resolved.SHA256 != pin([]byte(boxNow)) {
			t.Fatalf("STL identity: %+v", report.Files)
		}
		if len(report.Candidates) != 1 || report.Candidates[0].Status != "matched_sampled" || report.Candidates[0].MaxMM == nil || *report.Candidates[0].MaxMM != .04 || report.Candidates[0].Part != "bracket" || report.Candidates[0].Quantity != 1 || report.Candidates[0].Definition != "d1" {
			t.Fatalf("candidate: %+v", report.Candidates)
		}
	})
	t.Run("machine shortlist keeps uncertain and nonmatching states separate", func(t *testing.T) {
		repo, rep := setupRepo("structured-states", boxNow)
		for i, c := range []struct{ verdict, status string }{
			{`{"state":"not_proven","max_mm":0.21,"reason":"incomplete face checks"}`, "not_proven"},
			{`{"state":"mirrored","max_mm":1,"mirror_max_mm":0.04}`, "mirrored"},
			{`{"state":"no_match","max_mm":1}`, "no_match"},
			{`{"state":"not_checked","reason":"timeout"}`, "not_checked"},
			{`{"state":"matched","max_mm":0.1501}`, "not_checked"},
		} {
			path := filepath.Join(root, fmt.Sprintf("shortlist-state-%d.json", i))
			run(repo, t.TempDir(), rep, "", c.verdict, path)
			b, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var report printShortlist
			if err := json.Unmarshal(b, &report); err != nil {
				t.Fatal(err)
			}
			found := false
			for _, row := range report.Candidates {
				if row.Status == "matched_sampled" {
					t.Fatalf("unsafe promotion for %s", c.verdict)
				}
				if row.Status == c.status {
					found = true
				}
			}
			if !found {
				t.Fatalf("missing %s: %+v", c.status, report.Candidates)
			}
		}
	})
	t.Run("matched and cached", func(t *testing.T) {
		write("match.log", "", 0o644)
		repo, rep := setupRepo("matched", boxNow)
		cache := t.TempDir()
		verdict := `{"state":"matched","max_mm":0.04}`
		out1 := run(repo, cache, rep, "", verdict)
		for _, want := range []string{
			"**Matches**",
			"No checked point on these matched STLs is more than 0.15 mm from the part.",
			"max 0.04 mm (no checked point > 0.15 mm)",
			"| `bracket` (×1) | shape changed; max 0.04 mm (no checked point > 0.15 mm) | `prints/bracket.stl` |",
		} {
			if !strings.Contains(out1, want) {
				t.Errorf("missing %q in:\n%s", want, out1)
			}
		}
		if strings.Contains(out1, "**Changed parts with no matching STL") {
			t.Errorf("matched part should not be in noSTL:\n%s", out1)
		}
		// Second run hits stl-match-1/1 cache without invoking match-prints again.
		_ = run(repo, cache, rep, "", verdict)
		logData, _ := os.ReadFile(logFile)
		if calls := strings.Count(string(logData), "called"); calls != 1 {
			t.Fatalf("expected 1 match-prints call due to cache, got %d", calls)
		}
	})

	t.Run("not_proven", func(t *testing.T) {
		repo, rep := setupRepo("not-proven", boxNow)
		out := run(repo, t.TempDir(), rep, "", `{"state":"not_proven","max_mm":0.21,"reason":"small change or coarse export"}`)
		for _, want := range []string{
			"**Same size, not proven**",
			"same size, not proven (small change or coarse export)",
			"`prints/bracket.stl`",
		} {
			if !strings.Contains(out, want) {
				t.Errorf("missing %q in:\n%s", want, out)
			}
		}
		if strings.Contains(out, "**Matches**") {
			t.Errorf("not_proven must never appear in Matches:\n%s", out)
		}
	})

	t.Run("mirrored", func(t *testing.T) {
		repo, rep := setupRepo("mirrored", boxNow)
		out := run(repo, t.TempDir(), rep, "", `{"state":"mirrored","max_mm":3.2,"mirror_max_mm":0.01,"reason":"mirror image"}`)
		for _, want := range []string{
			"**Mirror image (does not match)**",
			"mirror image (does not match)",
			"`prints/bracket.stl`",
			"**Changed parts with no matching STL",
		} {
			if !strings.Contains(out, want) {
				t.Errorf("missing %q in:\n%s", want, out)
			}
		}
		if strings.Contains(out, "**Matches**") {
			t.Errorf("mirrored must never appear in Matches:\n%s", out)
		}
	})

	t.Run("no_match", func(t *testing.T) {
		repo, rep := setupRepo("no-match", boxNow)
		out := run(repo, t.TempDir(), rep, "", `{"state":"no_match","max_mm":1.5}`)
		for _, want := range []string{
			"**Changed parts with no matching STL",
			"**STL files changed in git with no matching part change in the STEP**",
			"- `prints/bracket.stl`",
		} {
			if !strings.Contains(out, want) {
				t.Errorf("missing %q in:\n%s", want, out)
			}
		}
		if strings.Contains(out, "**Matches**") {
			t.Errorf("no_match must never appear in Matches:\n%s", out)
		}
	})

	t.Run("open STL has gaps and is not sent to match-prints", func(t *testing.T) {
		write("match.log", "", 0o644)
		repo, rep := setupRepo("open-stl", openBox(10, 10, 20))
		out := run(repo, t.TempDir(), rep, "", `{"state":"matched","max_mm":0.0}`)
		for _, want := range []string{
			"**Not checked**",
			"`prints/bracket.stl` (has gaps)",
			"**Changed parts with no matching STL",
		} {
			if !strings.Contains(out, want) {
				t.Errorf("missing %q in:\n%s", want, out)
			}
		}
		if strings.Contains(out, "**Matches**") {
			t.Errorf("open STL must never appear in Matches:\n%s", out)
		}
		logData, _ := os.ReadFile(logFile)
		if strings.Contains(string(logData), "called") {
			t.Fatalf("open STL must not be sent to match-prints")
		}
	})

	t.Run("timeout is not checked and never cached", func(t *testing.T) {
		write("match.log", "", 0o644)
		repo, rep := setupRepo("timeout", boxNow)
		cache := t.TempDir()
		out := run(repo, cache, rep, "", `{"state":"not_checked","reason":"timeout"}`)
		for _, want := range []string{
			"**Not checked**",
			"not checked (ran out of time)",
			"`prints/bracket.stl`",
			"**Changed parts with no matching STL",
		} {
			if !strings.Contains(out, want) {
				t.Errorf("missing %q in:\n%s", want, out)
			}
		}
		if strings.Contains(out, "**Matches**") {
			t.Errorf("timeout must never appear in Matches:\n%s", out)
		}
		// Run again: timeout must NOT have been cached.
		_ = run(repo, cache, rep, "", `{"state":"matched","max_mm":0.01}`)
		logData, _ := os.ReadFile(logFile)
		if calls := strings.Count(string(logData), "called"); calls != 2 {
			t.Fatalf("expected timeout not to be cached (2 calls), got %d", calls)
		}
	})

	t.Run("worker error is not checked and never a match", func(t *testing.T) {
		repo, rep := setupRepo("worker-error", boxNow)
		out := run(repo, t.TempDir(), rep, "error", `{}`)
		for _, want := range []string{
			"**Not checked**",
			"not checked (worker error)",
			"`prints/bracket.stl`",
			"**Changed parts with no matching STL",
		} {
			if !strings.Contains(out, want) {
				t.Errorf("missing %q in:\n%s", want, out)
			}
		}
		if strings.Contains(out, "**Matches**") {
			t.Errorf("worker error must never appear in Matches:\n%s", out)
		}
	})

	t.Run("single-STEP unchanged prints keep legacy format", func(t *testing.T) {
		repo := filepath.Join(root, "unchanged-legacy")
		os.MkdirAll(repo, 0o755)
		git := func(args ...string) {
			t.Helper()
			cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.invalid"}, args...)...)
			cmd.Dir = repo
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git %v: %v\n%s", args, err, out)
			}
		}
		write("unchanged-legacy/a.step", "1000 600 cover sha_b", 0o644)
		write("unchanged-legacy/prints/cover.stl", box(10, 10, 10), 0o644)
		git("init", "-q")
		git("add", "-A")
		git("commit", "-qm", "base")
		write("unchanged-legacy/a.step", "1000.0 600 cover sha_h", 0o644)
		git("add", "-A")
		git("commit", "-qm", "head")
		rep := write("unchanged-legacy-report.json", `{"changes":[{"name":"cover","category":"geometry_modified","level":"definition","base":"d1","head":"d1"}]}`, 0o644)
		write("match.log", "", 0o644)
		out := run(repo, t.TempDir(), rep, "", `{"state":"matched","max_mm":0.0}`)
		for _, want := range []string{
			"**Unchanged STL files to verify**",
			"| Part | Why | STL, unchanged |",
			"| `cover` (×1) | shape changed | `prints/cover.stl` |",
			"Compare the surfaces yourself before printing.",
		} {
			if !strings.Contains(out, want) {
				t.Errorf("missing %q in:\n%s", want, out)
			}
		}
		logData, _ := os.ReadFile(logFile)
		if strings.Contains(string(logData), "called") {
			t.Fatalf("unchanged STL must not be sent to match-prints")
		}
	})

	t.Run("stl-1 cache ignored by stl-2 and unrelated open STL reported not checked", func(t *testing.T) {
		repo, rep := setupRepo("stl2-cache", box(5, 5, 5))
		// Add an unrelated open changed STL whose volume/area matches no part.
		write("stl2-cache/prints/unrelated_open.stl", openBox(3, 4, 5), 0o644)
		git := func(args ...string) {
			t.Helper()
			cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.invalid"}, args...)...)
			cmd.Dir = repo
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git %v: %v\n%s", args, err, out)
			}
		}
		git("add", "-A")
		git("commit", "-qm", "add unrelated open")
		// Seed a legacy stl-1 cache file claiming the open blob is valid (without Closed).
		hashCmd := exec.Command("git", "rev-parse", "HEAD:prints/unrelated_open.stl")
		hashCmd.Dir = repo
		blobBytes, err := hashCmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		blob := strings.TrimSpace(string(blobBytes))
		cache := t.TempDir()
		os.MkdirAll(filepath.Join(cache, "stl-1"), 0o755)
		os.WriteFile(filepath.Join(cache, "stl-1", blob+".json"), []byte(`{"Triangles":12,"Volume":60,"Area":94,"Dims":[3,4,5]}`), 0o644)

		cmd := exec.Command(os.Args[0], "-test.run=^TestReprintSurfaceMatchVerdicts$")
		cmd.Dir = repo
		cmd.Env = append(os.Environ(),
			"TEST_COMPAIR_ARGS=reprint -stl prints -report "+rep+" HEAD~2 HEAD a.step",
			"COMPAIR_GEOM="+tool,
			"COMPAIR_CACHE="+cache,
			"MOCK_VERDICT="+`{"state":"matched","max_mm":0.01}`,
		)
		outBytes, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("compair failed: %v\n%s", err, outBytes)
		}
		out := string(outBytes)
		if !strings.Contains(out, "`prints/unrelated_open.stl` (has gaps)") {
			t.Errorf("expected unrelated open STL in Not checked despite stl-1 cache:\n%s", out)
		}
		if _, err := os.Stat(filepath.Join(cache, "stl-2", blob+".json")); err != nil {
			t.Errorf("expected stl-2 cache entry created: %v", err)
		}
	})

	t.Run("pipe in worker reason is sanitized and boundary max_mm formatting", func(t *testing.T) {
		repo, rep := setupRepo("pipe-reason", boxNow)
		out := run(repo, t.TempDir(), rep, "", `{"state":"not_checked","reason":"bad|pipe|reason"}`)
		if strings.Contains(out, "bad|pipe|reason") {
			t.Errorf("pipe character should be sanitized from reason:\n%s", out)
		}
		if !strings.Contains(out, "bad pipe reason") {
			t.Errorf("expected sanitized reason text in:\n%s", out)
		}
		outNear := run(repo, t.TempDir(), rep, "", `{"state":"matched","max_mm":0.1499}`)
		if !strings.Contains(outNear, "0.1499 mm") {
			t.Errorf("expected 4-decimal boundary formatting for 0.1499 mm:\n%s", outNear)
		}
		outOver := run(repo, t.TempDir(), rep, "", `{"state":"matched","max_mm":0.1501}`)
		if strings.Contains(outOver, "**Matches**") || !strings.Contains(outOver, "invalid match distance") {
			t.Errorf("0.1501 mm must never appear in Matches:\n%s", outOver)
		}
	})

	t.Run("oversized STL reported as not checked too large", func(t *testing.T) {
		taken := t.TempDir()
		p := &prints{
			Dir: "prints", Base: "base", Head: "head",
			Files:   []*stlFile{{Path: "prints/huge.stl", Blob: "deadbeef", NotChecked: "too large"}},
			Changed: []string{"prints/huge.stl"},
		}
		pb, _ := json.Marshal(p)
		if err := os.WriteFile(filepath.Join(taken, "prints.json"), pb, 0o644); err != nil {
			t.Fatal(err)
		}
		baseStep := write("huge-base.step", "1000 600 cover sha_b", 0o644)
		headStep := write("huge-head.step", "2000 1000 cover sha_h", 0o644)
		rep := write("huge-report.json", `{"changes":[{"name":"cover","category":"geometry_modified","level":"definition","base":"d1","head":"d1"}]}`, 0o644)
		cmd := exec.Command(os.Args[0], "-test.run=^TestReprintSurfaceMatchVerdicts$")
		cmd.Dir = root
		cmd.Env = append(os.Environ(),
			"TEST_COMPAIR_ARGS=reprint -prints "+taken+" -report "+rep+" "+baseStep+" "+headStep,
			"COMPAIR_GEOM="+tool,
			"COMPAIR_CACHE="+t.TempDir(),
			"MOCK_VERDICT="+`{"state":"matched","max_mm":0.0}`,
		)
		outBytes, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("compair failed: %v\n%s", err, outBytes)
		}
		out := string(outBytes)
		if !strings.Contains(out, "**Not checked**") || !strings.Contains(out, "`prints/huge.stl` (too large)") {
			t.Errorf("expected oversized STL under Not checked (too large):\n%s", out)
		}
		if strings.Contains(out, "**Matches**") {
			t.Errorf("oversized STL must never appear in Matches:\n%s", out)
		}
	})
}
