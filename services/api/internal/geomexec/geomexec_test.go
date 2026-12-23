package geomexec

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/diff"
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

// fakeWorker stands in for datum-geom. Pairs whose base starts with "hang" never finish and
// start a child process of their own, "slow" ones take 1.5 seconds. "stuck" and "broken" ones
// have a result and then fail to be explained. "extract" hangs, or ends and leaves its child
// running.
func fakeWorker(t *testing.T) (bin, log string) {
	t.Helper()
	dir := t.TempDir()
	bin, log = filepath.Join(dir, "datum-geom"), filepath.Join(dir, "log")
	script := `#!/bin/bash
log() { echo "$*" >> "` + log + `"; }
hang() { sleep 300 & log "pid $!"; wait; }
crash() { echo "kernel crash" >&2; exit 3; }
case $1 in
version) echo '{}'; exit ;;
extract) if grep -q child "$2"; then sleep 300 & log "pid $!"; exit 0; fi; hang ;;
esac
log "worker $$"
echo '{"ready":true}'
while read -r line; do
  [[ $line =~ \"base\":\"([^\"]*)\" ]]; base=${BASH_REMATCH[1]}
  [[ $line =~ \"head\":\"([^\"]*)\" ]]; head=${BASH_REMATCH[1]}
  if [[ $line == *'"evidence"'* ]]; then
    log "explain $base"
    case $base in stuck*) hang ;; broken*) crash ;; esac
    echo "{\"base\":\"$base\",\"head\":\"$head\",\"evidence\":{\"for\":\"$base\",\"holes\":1}}"
  else
    log "start $base"
    case $base in
    hang*) hang ;;
    slow*) sleep 1.5 ;;
    short*) sleep 0.4 ;;
    lost*) echo '{"done":true}'; continue ;;
    other*) base=else ;;
    twice*) echo "{\"base\":\"$base\",\"head\":\"$head\",\"state\":\"different\",\"evidence\":{\"for\":\"$base\"}}" ;;
    crash*) crash ;;
    once*) if [ "$(grep -c "start $base\$" "` + log + `")" = 1 ]; then crash; fi ;;
    esac
    echo "a message from the kernel"
    echo "{\"base\":\"$base\",\"head\":\"$head\",\"state\":\"different\",\"evidence\":{\"for\":\"$base\"}}"
    case $base in last*) hang ;; esac
  fi
  echo '{"done":true}'
  log "end $base"
done
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

func geomPairs(names ...string) (pairs []diff.GeomPair) {
	for _, n := range names {
		pairs = append(pairs, diff.GeomPair{Base: n, Head: n + "2"})
	}
	return pairs
}

// noneLeft fails unless every process that the fake worker started has ended.
func noneLeft(t *testing.T, log string) {
	t.Helper()
	b, _ := os.ReadFile(log)
	found := false
	for line := range strings.Lines(string(b)) {
		pid, ok := strings.CutPrefix(strings.TrimSpace(line), "pid ")
		if !ok {
			continue
		}
		found = true
		for end := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
			out, _ := exec.Command("ps", "-o", "stat=", "-p", pid).Output()
			if s := strings.TrimSpace(string(out)); s == "" || s[0] == 'Z' {
				break
			}
			if time.Now().After(end) {
				t.Fatalf("process %s is still running", pid)
			}
		}
	}
	if !found {
		t.Error("the fake worker never hung")
	}
}

func TestSlowPairsDoNotHoldUpTheOthers(t *testing.T) {
	bin, log := fakeWorker(t)
	pairs := geomPairs("a", "hang1", "hang2", "hang3", "hang4", "b", "c")
	start := time.Now()
	got, err := Equivalence{R: &Runner{Bin: bin, Deadline: start.Add(8 * time.Second)}}.Compare(pairs)
	if err != nil {
		t.Fatal(err)
	}
	if took := time.Since(start); took > 9*time.Second {
		t.Errorf("took %s", took)
	}
	for _, p := range pairs {
		want := diff.GeomResult{State: "different", Evidence: map[string]any{"for": p.Base, "holes": 1.0}}
		if strings.HasPrefix(p.Base, "hang") {
			want = diff.GeomResult{State: "inconclusive", Evidence: map[string]any{diff.TimedOut: true}}
		}
		if !reflect.DeepEqual(got[p], want) {
			t.Errorf("%s: got %v", p.Base, got[p])
		}
	}
	b, _ := os.ReadFile(log)
	for _, name := range []string{"a", "b", "c"} {
		if n := strings.Count(string(b), "start "+name+"\n"); n != 1 {
			t.Errorf("%s was checked %d times", name, n)
		}
	}
	noneLeft(t, log)
}

func TestStoppedPairIsTriedAgainWithMoreTime(t *testing.T) {
	bin, log := fakeWorker(t)
	pairs := geomPairs("slow", "a", "b", "c", "d", "e")
	got, err := Equivalence{R: &Runner{Bin: bin, Deadline: time.Now().Add(3900 * time.Millisecond)}}.Compare(pairs)
	if err != nil || got[pairs[0]].State != "different" {
		t.Errorf("got %v, %v", got[pairs[0]], err)
	}
	if b, _ := os.ReadFile(log); strings.Count(string(b), "start slow\n") != 2 {
		t.Errorf("want two attempts, got:\n%s", b)
	}
}

func TestStoppedPairIsNotTriedAgainWithLessTime(t *testing.T) {
	bin, log := fakeWorker(t)
	// Each gets a quarter of the time that is left. Only the last two can get more later.
	pairs := geomPairs("hang1", "hang2", "hang3", "a")
	got, err := Equivalence{R: &Runner{Bin: bin, Deadline: time.Now().Add(8 * time.Second)}}.Compare(pairs)
	if err != nil || got[pairs[0]].State != "inconclusive" || got[pairs[3]].State != "different" {
		t.Errorf("got %v, %v", got, err)
	}
	b, _ := os.ReadFile(log)
	for i, want := range []int{1, 2, 2} {
		if n := strings.Count(string(b), "start "+pairs[i].Base+"\n"); n != want {
			t.Errorf("%s was tried %d times, not %d", pairs[i].Base, n, want)
		}
	}
}

func TestWorkerThatHangsAfterItsLastResult(t *testing.T) {
	bin, log := fakeWorker(t)
	pairs := geomPairs("a", "last")
	got, err := Equivalence{R: &Runner{Bin: bin, Deadline: time.Now().Add(time.Second)}}.Compare(pairs)
	if err != nil || got[pairs[1]].State != "different" {
		t.Errorf("got %v, %v", got, err)
	}
	noneLeft(t, log)
}

func TestCompareWithoutLimit(t *testing.T) {
	bin, _ := fakeWorker(t)
	r := &Runner{Bin: bin}
	got, err := Equivalence{R: r}.Compare(geomPairs("a", "slow", "twice"))
	if err != nil || len(got) != 3 || r.Calls != 1 {
		t.Errorf("got %v, %v in %d calls", got, err, r.Calls)
	}
	// A result that never came is no unchanged part, and does not cost the others theirs.
	for _, name := range []string{"lost", "crash", "other"} {
		pairs := geomPairs(name, "a")
		got, err := Equivalence{R: r}.Compare(pairs)
		if err != nil || got[pairs[0]].State != "inconclusive" || got[pairs[1]].State != "different" {
			t.Errorf("%s: got %v, %v", name, got, err)
		}
	}
}

// Naming what changed comes after every result, and never costs one.
func TestExplanationsComeLast(t *testing.T) {
	bin, log := fakeWorker(t)
	pairs := geomPairs("stuck", "a", "broken", "b")
	got, err := Equivalence{R: &Runner{Bin: bin, Deadline: time.Now().Add(4 * time.Second)}}.Compare(pairs)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range pairs {
		named := p.Base == "a" || p.Base == "b"
		if g := got[p]; g.State != "different" || g.Evidence["for"] != p.Base || (g.Evidence["holes"] != nil) != named {
			t.Errorf("%s: got %v", p.Base, g)
		}
	}
	if why, _ := got[pairs[2]].Evidence["explain_error"].(string); !strings.Contains(why, "kernel crash") {
		t.Errorf("the reason is missing: %v", got[pairs[2]])
	}
	b, _ := os.ReadFile(log)
	if text := string(b); strings.LastIndex(text, "start ") > strings.Index(text, "explain ") {
		t.Errorf("an explanation came before a result:\n%s", text)
	}
	noneLeft(t, log)
}

func TestPartsAreCheckedAtTheSameTime(t *testing.T) {
	names := []string{"short1", "crash", "short2", "once", "short3", "stuck", "short4", "broken", "short5", "short6", "short7", "short8"}
	var want string
	for _, jobs := range []int{1, 2, 4} {
		bin, log := fakeWorker(t)
		start := time.Now()
		got, err := Equivalence{R: &Runner{Bin: bin, Jobs: jobs, PartLimit: 2 * time.Second}}.Compare(geomPairs(names...))
		if err != nil {
			t.Fatal(err)
		}
		if took := time.Since(start); jobs == 4 && took > 4*time.Second { // one after another they take more than 5
			t.Errorf("%d jobs took %s", jobs, took)
		}
		var text strings.Builder
		for _, p := range geomPairs(names...) {
			b, err := json.Marshal(got[p])
			if err != nil {
				t.Fatal(err)
			}
			fmt.Fprintln(&text, p.Base, string(b))
		}
		if want == "" {
			want = text.String()
		}
		if text.String() != want {
			t.Errorf("%d jobs gave another result:\n%s\nnot\n%s", jobs, &text, want)
		}
		noneLeft(t, log)
	}
	for _, line := range []string{`short1 {"state":"different","evidence":{"for":"short1","holes":1}}`, `once {"state":"different","evidence":{"for":"once","holes":1}}`, `crash {"state":"inconclusive"`} {
		if !strings.Contains(want, line) {
			t.Errorf("%s is missing from:\n%s", line, want)
		}
	}
}

func TestNumberOfWorkers(t *testing.T) {
	defer func(f func() int64) { freeMemory = f }(freeMemory)
	for _, c := range []struct{ jobs, gigabytes, parts, want int }{
		{4, 64, 8, 4}, {4, 64, 3, 3}, {4, 3, 8, 3}, {4, 0, 8, 1}, {0, 64, 8, 1},
	} {
		freeMemory = func() int64 { return int64(c.gigabytes) << 30 }
		bin, log := fakeWorker(t)
		names := []string{"short1", "short2", "short3", "short4", "short5", "short6", "short7", "short8"}[:c.parts]
		if _, err := (Equivalence{R: &Runner{Bin: bin, Jobs: c.jobs}}).Compare(geomPairs(names...)); err != nil {
			t.Fatal(err)
		}
		if b, _ := os.ReadFile(log); strings.Count(string(b), "worker ") != c.want {
			t.Errorf("%+v: got\n%s", c, b)
		}
	}
}

// A part may end a worker because the memory was full, so it gets all of it the second time.
func TestCrashedPartIsTriedAgainAlone(t *testing.T) {
	bin, log := fakeWorker(t)
	var said strings.Builder
	pairs := geomPairs("once", "short1", "short2", "short3")
	got, err := Equivalence{R: &Runner{Bin: bin, Jobs: 3, Log: &said}}.Compare(pairs)
	if err != nil || got[pairs[0]].State != "different" {
		t.Errorf("got %v, %v", got, err)
	}
	if !strings.Contains(said.String(), "once and once2 crashed (exit status 3: kernel crash) and is tried again alone") {
		t.Errorf("the log says %q", said.String())
	}
	b, _ := os.ReadFile(log)
	_, after, _ := strings.Cut(string(b)[strings.LastIndex(string(b), "worker "):], "\n")
	if !strings.HasPrefix(after, "start once\nend once\nexplain once\n") {
		t.Errorf("the last worker was not new and alone:\n%s", b)
	}
}

func TestPartLimit(t *testing.T) {
	bin, log := fakeWorker(t)
	pairs := geomPairs("hang", "a")
	got, err := Equivalence{R: &Runner{Bin: bin, PartLimit: time.Second}}.Compare(pairs)
	if err != nil || !reflect.DeepEqual(got[pairs[0]], timedOut()) || got[pairs[1]].Evidence["holes"] == nil {
		t.Errorf("got %v, %v", got, err)
	}
	if b, _ := os.ReadFile(log); strings.Count(string(b), "start hang\n") != 1 {
		t.Errorf("more time would not have helped:\n%s", b)
	}
	noneLeft(t, log)
}

func TestAWorkerThatDoesNotStartIsAnError(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "datum-geom")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\necho no kernel >&2\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got, err := (Equivalence{R: &Runner{Bin: bin, Jobs: 2}}).Compare(geomPairs("a", "b", "c")); err == nil || !strings.Contains(err.Error(), "no kernel") {
		t.Errorf("got %v, %v", got, err)
	}
}

func TestExtractStopsAtTheDeadline(t *testing.T) {
	bin, log := fakeWorker(t)
	step, cache := filepath.Join(t.TempDir(), "part.step"), t.TempDir()
	for _, text := range []string{"hang", "child"} {
		if err := os.WriteFile(step, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
		r := &Runner{Bin: bin, CacheDir: cache, Deadline: time.Now().Add(time.Second)}
		if _, _, err := r.Extract(step); !errors.Is(err, ErrTime) {
			t.Errorf("%s: got %v", text, err)
		}
		noneLeft(t, log)
	}
	if left, _ := filepath.Glob(filepath.Join(cache, "extract", "*", "*")); len(left) > 0 {
		t.Errorf("an unfinished extraction was kept: %v", left)
	}
}

func TestBothFilesAreReadAtTheSameTime(t *testing.T) {
	defer func(f func() int64) { freeMemory = f }(freeMemory)
	base, head := filepath.Join(t.TempDir(), "base.step"), filepath.Join(t.TempDir(), "head.step")
	os.WriteFile(base, []byte("one"), 0o644)
	os.WriteFile(head, []byte("two"), 0o644)
	for _, c := range []struct {
		jobs       int
		free       int64
		head       string
		wantAtOnce int
	}{{2, 1 << 40, head, 2}, {1, 1 << 40, head, 1}, {2, 500 << 20, head, 1}, {2, 1 << 40, base, 1}} { // the last is one file twice
		freeMemory = func() int64 { return c.free }
		bin, log := fakeWorker(t)
		r := &Runner{Bin: bin, Jobs: c.jobs, CacheDir: t.TempDir(), Deadline: time.Now().Add(time.Second)}
		if _, _, err := r.ExtractPair(base, c.head); !errors.Is(err, ErrTime) || !strings.Contains(err.Error(), "reading base.step") {
			t.Errorf("%+v: got %v", c, err)
		}
		if b, _ := os.ReadFile(log); strings.Count(string(b), "pid ") != c.wantAtOnce {
			t.Errorf("%+v: got\n%s", c, b)
		}
		noneLeft(t, log)
	}
}

func TestInterruptEndsTheWorker(t *testing.T) {
	if bin := os.Getenv("TEST_FAKE_WORKER"); bin != "" { // the process that gets interrupted
		Equivalence{R: &Runner{Bin: bin, Jobs: 3}}.Compare(geomPairs("hang1", "hang2", "hang3"))
		return
	}
	for _, c := range []struct {
		setup string
		sigs  []syscall.Signal // the last one ends the command
	}{
		{"", []syscall.Signal{syscall.SIGTERM}},
		{"", []syscall.Signal{syscall.SIGINT}},
		{"", []syscall.Signal{syscall.SIGHUP}},
		{"trap '' HUP;", []syscall.Signal{syscall.SIGHUP, syscall.SIGTERM}}, // as nohup does
	} {
		bin, log := fakeWorker(t)
		cmd := exec.Command("sh", "-c", c.setup+` exec "$0" -test.run=^TestInterruptEndsTheWorker$`, os.Args[0])
		cmd.Env = append(os.Environ(), "TEST_FAKE_WORKER="+bin)
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
			if b, _ := os.ReadFile(log); strings.Count(string(b), "pid ") == 3 {
				break
			}
		}
		var sig syscall.Signal
		for _, sig = range c.sigs {
			cmd.Process.Signal(sig)
			time.Sleep(200 * time.Millisecond)
		}
		cmd.Wait()
		if ws := cmd.ProcessState.Sys().(syscall.WaitStatus); ws.Signal() != sig {
			t.Errorf("%v: the command ended with %v", sig, cmd.ProcessState)
		}
		noneLeft(t, log)
	}
}
