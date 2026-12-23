package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
	"github.com/Leo-Zh9/datum/services/api/internal/stl"
)

func TestHydrateGitLFSLeavesRegularSTEPAlone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "model.step")
	want := "ISO-10303-21;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"
	if err := os.WriteFile(path, []byte(want), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := hydrateGitLFS(context.Background(), path, "base", "model.step"); err != nil {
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
	if err := hydrateGitLFS(context.Background(), path, "base", "model.step"); err != nil {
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
  printf '{"format":"datum.extraction/1","roots":["d1"],"definitions":[{"key":"d1","name":"cover","kind":"part","geometry":"%s","props":{"volume":1}}]}' "$shape" > "$3/extraction.json"
  mkdir "$3/mesh" && cp '` + root + `/part.glb' "$3/mesh/$shape.glb" ;;
*) sleep 300 ;;
esac
`
	if err := os.WriteFile(filepath.Join(root, "part.glb"), []byte(glb(box(5, 5, 5))), 0o644); err != nil {
		t.Fatal(err)
	}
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
	for _, c := range []struct {
		args, want string
		code       int
	}{
		{"git -time-limit 2s HEAD~ HEAD a.step", "| geometry inconclusive | `cover` | the shape check ran out of time", 0},
		{"git -time-limit 2s -json-output ../a.json HEAD~ HEAD a.step", "ran out of time", 0},
		{"reprint -stl prints -report ../a.json HEAD~ HEAD a.step", "| `cover` | the shape check ran out of time |", 0},
		{"reprint -stl prints -report ../a.json HEAD~ HEAD a.step", "\n- `prints/![x](y).stl`\n", 0},
		{"reprint -stl drucke -report ../a.json HEAD~ HEAD a.step", "\n- `drucke/Gehäuse.STL`\n", 0},
		{"reprint -stl prints HEAD~ HEAD lfs.step", "\n- `prints/![x](y).stl`\n", 0},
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

func box(a, b, c float32) string { return boxes([6]float32{0, 0, 0, a, b, c}) }

// boxes is a binary STL. A box is given by two corners.
func boxes(list ...[6]float32) string {
	out := bytes.NewBuffer(make([]byte, 80))
	binary.Write(out, binary.LittleEndian, uint32(12*len(list)))
	for _, b := range list {
		corner := func(i int) [3]float32 { return [3]float32{b[3*(i>>2&1)], b[1+3*(i>>1&1)], b[2+3*(i&1)]} }
		for _, q := range [][4]int{{0, 1, 3, 2}, {4, 6, 7, 5}, {0, 4, 5, 1}, {2, 3, 7, 6}, {0, 2, 6, 4}, {1, 5, 7, 3}} {
			for _, t := range [][3]int{{q[0], q[1], q[2]}, {q[0], q[2], q[3]}} {
				out.Write(make([]byte, 12))
				binary.Write(out, binary.LittleEndian, [3][3]float32{corner(t[0]), corner(t[1]), corner(t[2])})
				out.Write(make([]byte, 2))
			}
		}
	}
	return out.String()
}

// glb is the file that the geometry worker writes for the part that a binary STL shows.
func glb(stl string) string {
	points, index := &strings.Builder{}, &bytes.Buffer{}
	n := (len(stl) - 84) / 50
	for i := range n {
		points.WriteString(stl[84+50*i+12 : 84+50*i+48])
	}
	for i := range 3 * n {
		binary.Write(index, binary.LittleEndian, uint32(i))
	}
	doc := fmt.Sprintf(`{"bufferViews":[{"byteLength":%d},{},{"byteOffset":%d,"byteLength":%d}]}`, points.Len(), points.Len(), index.Len())
	size := make([]byte, 4)
	binary.LittleEndian.PutUint32(size, uint32(len(doc)))
	return strings.Repeat("-", 12) + string(size) + "JSON" + doc + strings.Repeat("-", 8) + points.String() + index.String()
}

func TestReprint(t *testing.T) {
	if args := os.Getenv("TEST_DATUM_ARGS"); args != "" { // the command under test
		os.Args = append([]string{"datum"}, strings.Split(args, " ")...)
		patience = 2 * time.Second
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
	// The store has one file, "sha256:old". It takes longer than the patience for "sha256:slow" and hangs for "sha256:stuck". The log tells how often a file was asked for.
	write("bin/git", `#!/bin/sh
if [ "$1" != lfs ]; then exec '`+realGit+`' "$@"; fi
echo load >> '`+root+`/log'
case $(cat) in
*sha256:old*) cat '`+root+`/store' ;;
*sha256:slow*) for i in 1 2 3 4 5 6; do echo "download 1/1 $i/6 a.stl" >> "$GIT_LFS_PROGRESS"; sleep 0.5; done; cat '`+root+`/store' ;;
*sha256:stuck*) sleep 300 & echo "pid $!" >> '`+root+`/pids'; wait ;;
*) echo "object does not exist" >&2; exit 2 ;;
esac
`, 0o755)
	write("store", box(10, 10, 10), 0o644)
	// A STEP file holds the name of its only part.
	write("bin/datum-geom", `#!/bin/sh
case $1 in
version) echo '{}' ;;
extract)
  shape=$(cat "$2")
  printf '{"format":"datum.extraction/1","roots":["d1"],"definitions":[{"key":"d1","name":"cover","kind":"part","geometry":"%s","props":%s}]}' "$shape" "$(cat '`+root+`'/"$shape.json")" > "$3/extraction.json"
  mkdir "$3/mesh" && cp '`+root+`'/"$shape.glb" "$3/mesh/" ;;
esac
`, 0o755)
	write("report.json", `{"changes":[{"category":"geometry_modified","level":"definition","name":"cover","base":"d1","head":"d1"}]}`, 0o644)
	write("added.json", `{"changes":[{"category":"added","level":"definition","name":"cover","head":"d1"}]}`, 0o644)
	t.Setenv("PATH", filepath.Join(root, "bin")+string(os.PathListSeparator)+os.Getenv("PATH"))
	old, now := box(10, 10, 10), box(10, 10, 20)
	// A plate with two blocks on it that has no mirror plane, a mark of 1 mm in it, and one of 0.2 mm.
	foot, tall, low := [6]float32{0, 0, 0, 60, 40, 5}, [6]float32{0, 0, 5, 9, 14, 30}, [6]float32{40, 25, 5, 60, 40, 11}
	left := boxes(foot, tall, low)
	right := boxes([6]float32{-60, 0, 0, 0, 40, 5}, [6]float32{-9, 0, 5, 0, 14, 30}, [6]float32{-60, 25, 5, -40, 40, 11})
	mark := boxes(foot, tall, low, [6]float32{25, 5, 5, 30, 6, 6})
	scratch := boxes(foot, tall, low, [6]float32{25, 5, 5, 30, 6, 5.2})
	hair := boxes(foot, tall, low, [6]float32{25, 5, 5, 30, 6, 5.1})
	for name, shape := range map[string]string{"gap": left, "none": old, "old": old, "now": now, "left": left, "mark": mark, "hair": hair} {
		write("shape.stl", shape, 0o644)
		m, err := stl.Read(filepath.Join(root, "shape.stl"))
		if err != nil {
			t.Fatal(err)
		}
		props, _ := json.Marshal(extraction.Props{Volume: m.Volume, Area: m.Area, Centroid: m.Centroid, PrincipalMoments: m.Moments, PrincipalAxes: m.Axes[:]})
		if name == "gap" { // the CAD kernel cannot turn the top of the low block, the last face, into triangles
			shape = left[:80] + "\x22" + left[81:84+34*50]
		}
		write(name+".json", string(props), 0o644)
		write(name+".glb", glb(shape), 0o644)
	}
	lfs := func(id string) string { return gitLFSPointer + "oid sha256:" + id + "\nsize 684\n" }
	type files map[string]string
	const stale, reprint, none = "**STL looks out of date", "**Reprint (the STL changed", "**Changed parts with no matching STL (not printed, or the STL is missing"
	const caughtUp, nearly = "**No reprint: the STEP caught up", "**STL does not match the part, or only nearly**"
	for i, c := range []struct {
		name         string
		before, head files
		dir          string
		want, not    []string
		loads        int
	}{
		{"unchanged", files{"a.stl": old}, files{"a.stl": old}, "", []string{stale, "| the part is now of another size or shape | `prints/a.stl` |"}, []string{"could not be read"}, 0},
		{"updated", files{"a.stl": old}, files{"a.stl": now}, "", []string{reprint, "| `prints/a.stl` |"}, []string{stale}, 0},
		{"replaced by something else", files{"a.stl": old}, files{"a.stl": box(1, 2, 3)}, "", []string{none + ")**", "\n- `prints/a.stl`\n"}, []string{stale}, 0},
		{"damaged", files{"a.stl": old, "b.stl": box(1, 2, 3)}, files{"a.stl": "solid", "b.stl": box(1, 2, 3)}, "",
			[]string{"**1 of 2 STL files could not be read.**", "Git LFS could not load them: `prints/a.stl`.", none + ", or it was not checked)**"}, []string{stale, "\n- `prints/a.stl`"}, 0},
		{"in Git LFS", files{"a.stl": lfs("old"), "b.stl": lfs("old")}, files{"a.stl": lfs("old"), "b.stl": box(1, 2, 3)}, "", []string{stale}, []string{"could not be read"}, 1},
		{"gone from the store", files{"a.stl": lfs("gone")}, files{"a.stl": lfs("gone")}, "", []string{"**No prints checked.** None of the STL files in `prints` could be read (1).", "object does not exist"}, []string{none, stale}, 2},
		{"stuck store", files{"a.stl": lfs("stuck"), "b.stl": lfs("stuck"), "c.stl": old}, files{"a.stl": lfs("stuck"), "b.stl": lfs("stuck"), "c.stl": old}, "",
			[]string{stale, "**2 of 3 STL files were not checked, because Git LFS sent nothing for a minute.** They may or may not match: `prints/a.stl`, `prints/b.stl`."}, []string{"could not be read"}, 4},
		{"slow store", files{"a.stl": lfs("slow")}, files{"a.stl": lfs("slow")}, "", []string{stale, "| `prints/a.stl` |"}, []string{"not checked"}, 1},
		{"a draft is released", files{"a.stl": old, "../draft/plate.stl": now}, files{"a.stl": now, "../draft/plate.stl": now}, "",
			[]string{reprint, "| `prints/a.stl` |"}, []string{caughtUp, stale}, 0},
		{"a draft beside it is released", files{"a.stl": old, "draft/plate.stl": now}, files{"a.stl": now, "draft/plate.stl": now}, "",
			[]string{reprint, "| shape changed | `prints/a.stl` |", caughtUp, "| `prints/draft/plate.stl` |"}, []string{stale}, 0},
		{"a draft moves in", files{"a.stl": old, "../draft/plate.stl": now}, files{"a.stl": old, "plate.stl": now}, "",
			[]string{reprint, "| `prints/plate.stl` |"}, []string{caughtUp}, 0},
		{"one of two versions deleted", files{"a.stl": old, "v0/clip.stl": box(1, 2, 3), "v1/clip.stl": box(1, 2, 4)}, files{"a.stl": old, "v0/clip.stl": box(1, 2, 3)}, "",
			[]string{stale, "\n- `prints/v1/clip.stl`\n"}, []string{"clip.stl`\n- "}, 0},
		{"one of two copies deleted", files{"a.stl": old, "b.stl": box(1, 2, 3), "c.stl": box(1, 2, 3)}, files{"a.stl": old, "b.stl": box(1, 2, 3)}, "",
			[]string{stale, "\n- `prints/c.stl`\n"}, nil, 0},
		{"no time for a stuck store", files{"a.stl": now}, files{"a.stl": lfs("stuck")}, "prints -time-limit 500ms",
			[]string{"**No prints checked.**\n\n**1 of 1 STL files were not checked, because the time ran out.**"}, []string{stale, "\n- `prints/a.stl`"}, -1}, // the time can end before the first load
		{"moved", files{"../old/a.stl": old, "../old/b.stl": box(1, 2, 3)}, files{"a.stl": old, "b.stl": box(1, 2, 3)}, "", []string{stale, "| `prints/a.stl` |"}, []string{"no matching part change"}, 0},
		{"new name", files{"a.stl": old, "b.stl": box(1, 2, 3)}, files{"a.stl": old, "c.stl": box(1, 2, 3)}, "", []string{stale}, []string{"no matching part change"}, 0},
		{"deleted", files{"a.stl": old, "b.stl": box(1, 2, 3)}, files{"a.stl": old}, "", []string{stale, "\n- `prints/b.stl`\n"}, nil, 0},
		{"folder deleted", files{"a.stl": old}, files{}, "", []string{"`prints` holds no STL file in HEAD. It had 1 in HEAD~."}, []string{"Check the name"}, 0},
		{"no such folder", files{"a.stl": old}, files{"a.stl": old}, "nope", []string{"`nope` holds no STL file in HEAD. Check the name of the folder."}, nil, 0},
		{"caught up", files{"part": "left", "a.stl": mark}, files{"part": "mark", "a.stl": mark}, "",
			[]string{caughtUp, "| the part before was up to 1.00 mm off | `prints/a.stl` |"}, []string{stale, reprint, nearly}, 0},
		{"a small change only in the STEP", files{"part": "left", "a.stl": left}, files{"part": "mark", "a.stl": left}, "",
			[]string{stale, "| the part is now up to 1.00 mm off | `prints/a.stl` |"}, []string{reprint, nearly}, 0},
		{"mirrored", files{"part": "old", "a.stl": left}, files{"part": "left", "a.stl": right}, "",
			[]string{nearly, "| does not match: the part is its mirror image; the STL changed too | `prints/a.stl` |"}, []string{reprint, none, "\n- `prints/a.stl`"}, 0},
		{"not the same", files{"part": "old", "a.stl": left}, files{"part": "left", "a.stl": mark}, "",
			[]string{nearly, "| does not match: the part is up to 1.00 mm off; the STL changed too |"}, []string{reprint, none}, 0},
		{"not proven", files{"part": "old", "a.stl": scratch}, files{"part": "left", "a.stl": scratch}, "",
			[]string{nearly, "| same size, not proven: the part is up to 0.20 mm off, which can be a small change or a coarse export |"}, []string{caughtUp, "changed too"}, 0},
		{"a change too small to see", files{"part": "left", "a.stl": left}, files{"part": "hair", "a.stl": left}, "",
			[]string{nearly, "| same size, not proven: it matches the part before and after |"}, []string{caughtUp, stale}, 0},
		{"a face that could not be read", files{"part": "old", "a.stl": old}, files{"part": "gap", "a.stl": left}, "",
			[]string{nearly, "| same size, not proven: the part is the same except at a face that could not be read; the STL changed too |"}, []string{reprint, none}, 0},
		{"new part", files{"part": "none", "a.stl": left}, files{"part": "left", "a.stl": left}, "",
			[]string{caughtUp, "| the part is new in the STEP | `prints/a.stl` |"}, []string{reprint, nearly}, 0},
		{"gaps", files{"a.stl": now}, files{"a.stl": old[:80] + "\x0b\x00\x00\x00" + old[84:84+11*50]}, "",
			[]string{"**1 of 1 STL files were not checked, because their surface has gaps.**", none + ", or it was not checked)**"}, []string{stale, reprint, "\n- `prints/a.stl`"}, 0},
		{"no time", files{"a.stl": now}, files{"a.stl": old}, "prints -time-limit 1ns",
			[]string{"**1 of 1 STL files were not checked, because the time ran out.**"}, []string{stale, reprint, "\n- `prints/a.stl`"}, 0},
		{"outside", files{"a.stl": old}, files{"a.stl": old}, "../prints", []string{"**No prints checked.** `../prints` is not a folder in the repository."}, nil, 0},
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
				write(repo+"/a.step", cmp.Or(prints["part"], []string{"old", "now"}[n]), 0o644)
				if n == 0 {
					git("init", "-q")
				}
				os.RemoveAll(filepath.Join(root, repo, "prints"))
				os.RemoveAll(filepath.Join(root, repo, "old"))
				os.RemoveAll(filepath.Join(root, repo, "draft"))
				for name, text := range prints {
					if name == "part" { // in the STEP file, not a print
						continue
					}
					write(repo+"/prints/"+name, text, 0o644)
				}
				git("add", "-A")
				git("commit", "-qm", "Next")
			}
			write("log", "", 0o644)
			dir := c.dir
			if dir == "" {
				dir = "prints"
			}
			rep := "report.json"
			if c.before["part"] == "none" {
				rep = "added.json"
			}
			cache := t.TempDir()
			for range 2 { // as for two STEP files in one review
				cmd := exec.Command(os.Args[0], "-test.run=^TestReprint$")
				cmd.Dir = filepath.Join(root, repo)
				cmd.Env = append(os.Environ(), "TEST_DATUM_ARGS=reprint -stl "+dir+" -report "+filepath.Join(root, rep)+" HEAD~ HEAD a.step",
					"DATUM_GEOM="+filepath.Join(root, "bin/datum-geom"), "DATUM_CACHE="+cache)
				out, err := cmd.CombinedOutput()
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
			if loads := strings.Count(string(log), "load"); err != nil || c.loads >= 0 && loads != c.loads {
				t.Errorf("asked Git LFS %d times, want %d", loads, c.loads)
			}
		})
	}
	// Nothing keeps running when a stuck store is given up.
	pids, err := os.ReadFile(filepath.Join(root, "pids"))
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Fields(strings.ReplaceAll(string(pids), "pid ", "")) {
		pid, err := strconv.Atoi(line)
		if err != nil {
			t.Fatal(err)
		}
		state, _ := exec.Command("ps", "-o", "stat=", "-p", line).Output()
		if s := strings.TrimSpace(string(state)); syscall.Kill(pid, 0) == nil && s != "" && s[0] != 'Z' {
			t.Errorf("process %d still runs", pid)
		}
	}
}

func TestReprintSeveralFiles(t *testing.T) {
	if args := os.Getenv("TEST_DATUM_ARGS"); args != "" { // the command under test
		os.Args = append([]string{"datum"}, strings.Split(args, " ")...)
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
	// A STEP file holds the name of its only part.
	write("datum-geom", `#!/bin/sh
case $1 in
version) echo '{}' ;;
extract)
  shape=$(cat "$2")
  printf '{"format":"datum.extraction/1","roots":["d1"],"definitions":[{"key":"d1","name":"cover","kind":"part","geometry":"%s","props":{}}]}' "$shape" > "$3/extraction.json"
  mkdir "$3/mesh" && cp '`+root+`'/"$shape.glb" "$3/mesh/" ;;
esac
`, 0o755)
	body, body2, shroud, shroud2 := box(10, 10, 10), box(10, 10, 20), box(10, 20, 30), box(20, 20, 30)
	for name, shape := range map[string]string{"body": body, "body2": body2, "shroud": shroud, "shroud2": shroud2} {
		write(name+".glb", glb(shape), 0o644)
	}
	write("report.json", `{"changes":[{"category":"geometry_modified","level":"definition","name":"cover","base":"d1","head":"d1"}]}`, 0o644)
	repo := filepath.Join(root, "repo")
	for n, files := range []map[string]string{
		{"body.step": "body", "shroud |.step": "shroud", "prints/body.stl": body, "prints/shroud.stl": shroud, "prints/clip.stl": box(1, 1, 1)},
		{"body.step": "body2", "new shroud.step": "shroud2", "prints/body.stl": body2, "prints/shroud.stl": shroud2, "prints/clip.stl": box(1, 1, 2)},
	} {
		os.RemoveAll(filepath.Join(repo, "prints"))
		for name, text := range files {
			write("repo/"+name, text, 0o644)
		}
		for _, args := range [][]string{{"init", "-q"}, {"add", "-A"}, {"-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", fmt.Sprint(n)}} {
			cmd := exec.Command("git", args...)
			cmd.Dir = repo
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git %v: %v\n%s", args, err, out)
			}
		}
	}
	report := filepath.Join(root, "report.json")
	write("list", strings.Join([]string{report, "body.step", "body.step", report, "shroud |.step", "new shroud.step", ""}, "\x00"), 0o644)
	write("short", report+"\x00body.step\x00", 0o644)
	for _, c := range []struct {
		list, want string
		code       int
	}{
		{"list", "**Reprint (the STL changed and so did the part)**\n\n| Part | Why | STL |\n|---|---|---|\n" +
			"| `cover` (×1) in `body.step` | shape changed | `prints/body.stl` |\n" +
			"| `cover` (×1) in `new shroud.step` | shape changed | `prints/shroud.stl` |\n\n" +
			"**STL files changed in git with no matching part change in the STEP** (re-exported only, or the STEP was not updated)\n\n- `prints/clip.stl`\n", 0},
		{"short", "does not have three names for each file", 2},
	} {
		cmd := exec.Command(os.Args[0], "-test.run=^TestReprintSeveralFiles$")
		cmd.Dir = repo
		cmd.Env = append(os.Environ(), "TEST_DATUM_ARGS=reprint -stl prints -files "+filepath.Join(root, c.list)+" HEAD~ HEAD",
			"DATUM_GEOM="+filepath.Join(root, "datum-geom"), "DATUM_CACHE="+t.TempDir())
		out, _ := cmd.CombinedOutput()
		if code := cmd.ProcessState.ExitCode(); code != c.code || !strings.Contains(string(out), c.want) {
			t.Errorf("%s: exit %d\n%s", c.list, code, out)
		}
	}
}

func TestSmallPrintsComeFirst(t *testing.T) {
	defer runtime.GOMAXPROCS(runtime.GOMAXPROCS(1))
	root := t.TempDir()
	write := func(name, text string) *stlFile {
		t.Helper()
		path := filepath.Join(root, name)
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
		return &stlFile{Path: name, file: path}
	}
	cloud := make([][6]float32, 50_000)
	for i := range cloud {
		x := float32(2 * i)
		cloud[i] = [6]float32{x, 0, 0, x + 1, 1, 1}
	}
	large, small := boxes(cloud...), box(10, 10, 10)
	found := []*stlFile{write("a.stl", large), write("b.stl", large), write("c.stl", large), write("d.stl", small)}
	parts := map[string]part{"cover": {write("cover.glb", glb(small)).file, &extraction.Props{}}}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := fitSTL(ctx, found, parts); err != nil {
		t.Fatal(err)
	}
	if f := found[3]; f.err != nil || f.fits["cover"].kind != matches {
		t.Error("the small file was not checked:", f.err)
	}
}
