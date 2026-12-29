package geomexec

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/Leo-Zh9/compair/services/api/internal/diff"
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
	built := write(t, filepath.Join(root, "compair/services/api/bin/compair"))
	installed := write(t, filepath.Join(root, "local/bin/compair"))
	link := filepath.Join(root, "local/bin/linked")
	if err := os.Symlink(built, link); err != nil {
		t.Fatal(err)
	}
	// A repository under review can hold any file, and the command runs inside it.
	reviewed := filepath.Join(root, "reviewed")
	write(t, filepath.Join(reviewed, "compair-geom"))
	write(t, filepath.Join(reviewed, "workers/geometry/.venv/bin/compair-geom"))
	copied := write(t, filepath.Join(reviewed, "tools/cad/bin/compair"))
	t.Chdir(reviewed)
	t.Setenv("COMPAIR_GEOM", "")

	if got := findTool(built); got != "compair-geom" {
		t.Errorf("before setup: got %q", got)
	}
	tool := write(t, filepath.Join(root, "compair/workers/geometry/.venv/bin/compair-geom"))
	for exe, want := range map[string]string{built: tool, link: tool, installed: "compair-geom", copied: "compair-geom", "": "compair-geom"} {
		if got := findTool(exe); got != want {
			t.Errorf("%q: got %q, want %q", exe, got, want)
		}
	}
	t.Setenv("COMPAIR_GEOM", "/elsewhere/compair-geom")
	if got := findTool(built); got != "/elsewhere/compair-geom" {
		t.Errorf("COMPAIR_GEOM did not win: got %q", got)
	}
}

func TestMissingToolSaysHowToFixIt(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "compair-geom")
	for _, path := range []string{"/nowhere", ".", ""} {
		t.Setenv("PATH", path)
		for _, bin := range []string{"compair-geom", "/nowhere/compair-geom"} {
			_, err := (&Runner{Bin: bin}).Version()
			if err == nil {
				t.Fatalf("PATH=%q: ran %s", path, bin)
			}
			for _, want := range []string{bin, "COMPAIR_GEOM", "make setup"} {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("PATH=%q: %q does not mention %s", path, err, want)
				}
			}
		}
	}
}

// fakeWorker stands in for compair-geom. Pairs whose base starts with "hang" never finish and
// start a child process of their own, "slow" ones take 1.5 seconds. "extract" hangs, or
// ends and leaves its child running.
func fakeWorker(t *testing.T) (bin, log string) {
	t.Helper()
	dir := t.TempDir()
	bin, log = filepath.Join(dir, "compair-geom"), filepath.Join(dir, "log")
	script := `#!/bin/sh
hang() { sleep 300 & echo "pid $!" >> "` + log + `"; wait; }
case $1 in
version) echo '{}'; exit ;;
extract) if grep -q child "$2"; then sleep 300 & echo "pid $!" >> "` + log + `"; exit 0; fi; hang ;;
esac
{ cat; echo; } | tr '{' '\n' | sed -n 's/.*"base":"\([^"]*\)","head":"\([^"]*\)".*/\1 \2/p' | while read -r base head; do
  if [ $1 = explain ]; then
    echo "explain $base" >> "` + log + `"
    case $base in stuck*) hang ;; broken*) echo "kernel crash" >&2; exit 3 ;; esac
    echo "{\"base\":\"$base\",\"head\":\"$head\",\"evidence\":{\"for\":\"$base\",\"holes\":1}}"
    continue
  fi
  echo "start $base" >> "` + log + `"
  case $base in
  hang*) hang ;;
  slow*) sleep 1.5 ;;
  lost*) continue ;;
  other*) base=else ;;
  twice*) echo "{\"base\":\"$base\",\"head\":\"$head\",\"state\":\"different\",\"evidence\":{\"for\":\"$base\"}}" ;;
  crash*) echo "kernel crash" >&2; exit 3 ;;
  esac
  echo "a message from the kernel"
  echo "{\"base\":\"$base\",\"head\":\"$head\",\"state\":\"different\",\"evidence\":{\"for\":\"$base\"}}"
  case $base in last*) hang ;; esac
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
	if err != nil || len(got) != 3 || r.Calls != 2 { // one for the results, one for what changed
		t.Errorf("got %v, %v in %d calls", got, err, r.Calls)
	}
	// A result that never came is an error, not an unchanged part.
	for _, name := range []string{"lost", "crash", "other"} {
		if got, err := (Equivalence{R: r}).Compare(geomPairs("a", name)); err == nil {
			t.Errorf("%s: got %v", name, got)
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
	if got[pairs[2]].Evidence["explain_error"] != "kernel crash" {
		t.Errorf("the reason is missing: %v", got[pairs[2]])
	}
	b, _ := os.ReadFile(log)
	if text := string(b); strings.LastIndex(text, "start ") > strings.Index(text, "explain ") {
		t.Errorf("an explanation came before a result:\n%s", text)
	}
	noneLeft(t, log)

	// A worker that uses up the time after its result leaves the pair without an explanation, not without a result.
	bin, log = fakeWorker(t)
	pairs = geomPairs("last")
	got, err = Equivalence{R: &Runner{Bin: bin, Deadline: time.Now().Add(time.Second)}}.Compare(pairs)
	if err != nil || got[pairs[0]].State != "different" || got[pairs[0]].Evidence["holes"] != nil {
		t.Errorf("got %v, %v", got, err)
	}
	if b, _ := os.ReadFile(log); strings.Contains(string(b), "explain") {
		t.Errorf("explained after the time was up:\n%s", b)
	}
}

// A pair whose check never finishes costs the others nothing, and one that finishes at its second
// try is explained as well. No pair is explained twice.
func TestAStuckPairDoesNotCostTheOthersTheirExplanation(t *testing.T) {
	for first, state := range map[string]string{"hang": "inconclusive", "slow": "different"} {
		for _, names := range [][]string{{first, "a", "b", "c"}, {"a", "b", "c", first}} {
			bin, log := fakeWorker(t)
			pairs := geomPairs(names...)
			got, err := Equivalence{R: &Runner{Bin: bin, Deadline: time.Now().Add(5 * time.Second)}}.Compare(pairs)
			if err != nil {
				t.Fatal(err)
			}
			b, _ := os.ReadFile(log)
			if n := strings.Count(string(b), "start "+first+"\n"); n != 2 {
				t.Errorf("%s was tried %d times", first, n)
			}
			for _, p := range pairs {
				want, times := "different", 1
				if p.Base == first && state != "different" {
					want, times = state, 0
				}
				if g := got[p]; g.State != want || (g.Evidence["holes"] != nil) != (times == 1) {
					t.Errorf("%s: %s: got %v", first, p.Base, g)
				}
				if n := strings.Count(string(b), "explain "+p.Base+"\n"); n != times {
					t.Errorf("%s: %s was explained %d times", first, p.Base, n)
				}
			}
			if first == "hang" {
				noneLeft(t, log)
			}
		}
	}
}

// Explanations that never come leave a stopped pair the time for its second try.
func TestExplanationsLeaveTimeForTheSecondTry(t *testing.T) {
	bin, log := fakeWorker(t)
	pairs := geomPairs("slow", "stuck1", "stuck2", "stuck3", "stuck4", "stuck5", "stuck6")
	got, err := Equivalence{R: &Runner{Bin: bin, Deadline: time.Now().Add(5800 * time.Millisecond)}}.Compare(pairs)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range pairs {
		if got[p].State != "different" {
			t.Errorf("%s: got %v", p.Base, got[p])
		}
	}
	noneLeft(t, log)
}

func TestAWorkerThatCannotExplainIsNotAskedForEveryPair(t *testing.T) {
	bin, log := fakeWorker(t)
	pairs := geomPairs("broken1", "broken2", "broken3", "broken4", "broken5")
	got, err := Equivalence{R: &Runner{Bin: bin}}.Compare(pairs)
	if err != nil || len(got) != 5 || got[pairs[4]].State != "different" {
		t.Errorf("got %v, %v", got, err)
	}
	if b, _ := os.ReadFile(log); strings.Count(string(b), "explain ") != 3 {
		t.Errorf("want three attempts:\n%s", b)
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

func TestInterruptEndsTheWorker(t *testing.T) {
	if bin := os.Getenv("TEST_FAKE_WORKER"); bin != "" { // the process that gets interrupted
		Equivalence{R: &Runner{Bin: bin}}.Compare(geomPairs("hang"))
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
			if b, _ := os.ReadFile(log); strings.Contains(string(b), "pid ") {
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

// The Action shows this line in its comment, so it has the words of the worker and not its JSON.
func TestExtractSaysWhyAFileCannotBeRead(t *testing.T) {
	dir := t.TempDir()
	bin, step := filepath.Join(dir, "compair-geom"), filepath.Join(dir, "part.step")
	script := `#!/bin/sh
if [ "$1" = version ]; then echo "{}"; else echo '{"error":{"code":"not_step","message":"STEP header section missing"}}'; exit 2; fi
`
	for path, content := range map[string]string{bin: script, step: "x"} {
		if err := os.WriteFile(path, []byte(content), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	_, _, err := (&Runner{Bin: bin, CacheDir: filepath.Join(dir, "cache")}).Extract(step)
	if err == nil || err.Error() != "extract part.step: STEP header section missing" {
		t.Error(err)
	}
}
