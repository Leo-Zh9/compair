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
)

func cacheWorker(t *testing.T) (bin, log, fail string) {
	t.Helper()
	root := t.TempDir()
	bin, log, fail = filepath.Join(root, "worker"), filepath.Join(root, "log"), filepath.Join(root, "fail")
	script := `#!/bin/sh
set -eu
hash_file() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi; }
case "$1" in
version) echo '{"extract":"4"}'; exit 0 ;;
extract)
  echo extract >> "` + log + `"
  if [ -f "` + fail + `" ]; then
    if [ "$(cat "` + fail + `")" = hang ]; then rm "` + fail + `"; sleep 300; fi
    exit 3
  fi
  sleep 0.2
  mkdir "$3/geom" "$3/mesh"
  printf brep > "$3/shape"
  geom=$(hash_file "$3/shape" | cut -d' ' -f1)
  mv "$3/shape" "$3/geom/$geom.brep"
  printf mesh > "$3/mesh/$geom.glb"
  src=$(hash_file "$2" | cut -d' ' -f1)
  n=$(wc -c < "$2")
  printf '{"format":"compair.extraction/1","algo":"4","source":{"sha256":"%s","bytes":%s},"roots":["root"],"definitions":[{"key":"root","kind":"part","geometry":"%s","props":{}}]}' "$src" "$n" "$geom" > "$3/extraction.json"
  echo '{}'
  ;;
esac
`
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return bin, log, fail
}

// The same executable is invoked as independent processes below, so this
// exercises the filesystem lock rather than an in-process Go mutex.
func TestExtractConcurrentPublication(t *testing.T) {
	if bin := os.Getenv("TEST_CACHE_WORKER"); bin != "" {
		r := &Runner{Bin: bin, CacheDir: os.Getenv("TEST_CACHE_DIR"), Deadline: time.Now().Add(10 * time.Second)}
		e, dir, err := r.Extract(os.Getenv("TEST_CACHE_STEP"))
		if err != nil {
			t.Fatal(err)
		}
		b, err := json.Marshal(e)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(os.Getenv("TEST_CACHE_RESULT"), b, 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(filepath.Join(dir, "extraction.json")); err != nil {
			t.Fatal(err)
		}
		return
	}
	bin, log, _ := cacheWorker(t)
	cache, root := t.TempDir(), t.TempDir()
	step := filepath.Join(root, "base.step")
	if err := os.WriteFile(step, []byte("same immutable source"), 0o600); err != nil {
		t.Fatal(err)
	}
	var cmds []*exec.Cmd
	for i := range 5 {
		cmd := exec.Command(os.Args[0], "-test.run=^TestExtractConcurrentPublication$")
		cmd.Env = append(os.Environ(), "TEST_CACHE_WORKER="+bin, "TEST_CACHE_DIR="+cache,
			"TEST_CACHE_STEP="+step, "TEST_CACHE_RESULT="+filepath.Join(root, fmt.Sprint(i)))
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		cmds = append(cmds, cmd)
	}
	for _, cmd := range cmds {
		if err := cmd.Wait(); err != nil {
			t.Fatal(err)
		}
	}
	b, err := os.ReadFile(log)
	if err != nil || strings.Count(string(b), "extract") != 1 {
		t.Fatalf("expected one successful extraction, got %q, %v", b, err)
	}
	want, err := os.ReadFile(filepath.Join(root, "0"))
	if err != nil {
		t.Fatal(err)
	}
	for i := 1; i < len(cmds); i++ {
		got, err := os.ReadFile(filepath.Join(root, fmt.Sprint(i)))
		if err != nil || !reflect.DeepEqual(want, got) {
			t.Fatalf("process %d returned different evidence: %s %v", i, got, err)
		}
	}
	r := &Runner{Bin: bin, CacheDir: cache}
	_, dir, err := r.Extract(step)
	if err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(dir, "extraction.json")
	before, err := os.Stat(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.Extract(step); err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(manifest)
	if err != nil || !os.SameFile(before, after) {
		t.Fatalf("valid published manifest was replaced: %v", err)
	}
	children, err := os.ReadDir(filepath.Dir(dir))
	if err != nil || len(children) != 1 {
		t.Fatalf("temporary extraction left behind: %v %v", children, err)
	}
}

func TestExtractCorruptionAndWorkerFailureRetry(t *testing.T) {
	bin, log, fail := cacheWorker(t)
	step := filepath.Join(t.TempDir(), "base.step")
	if err := os.WriteFile(step, []byte("source"), 0o600); err != nil {
		t.Fatal(err)
	}
	r := &Runner{Bin: bin, CacheDir: t.TempDir()}
	original, dir, err := r.Extract(step)
	if err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(dir, "extraction.json")
	wrong := *original
	wrong.Source.SHA256 = strings.Repeat("0", 64)
	corrupt, err := json.Marshal(wrong)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manifest, corrupt, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fail, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.Extract(step); err == nil {
		t.Fatal("corrupt result or failing worker accepted")
	}
	// A failed retry must not publish partial bytes.
	if _, err := loadExtraction(dir, original.Source.SHA256); err == nil {
		t.Fatal("corrupt result became valid")
	}
	if err := os.Remove(fail); err != nil {
		t.Fatal(err)
	}
	repaired, sameDir, err := r.Extract(step)
	if err != nil || sameDir != dir || !reflect.DeepEqual(original, repaired) {
		t.Fatalf("retry changed extraction: %v %v", repaired, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "extraction.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	again, _, err := r.Extract(step)
	if err != nil || !reflect.DeepEqual(original, again) {
		t.Fatalf("manifest corruption not recovered: %v %v", again, err)
	}
	b, err := os.ReadFile(log)
	if err != nil || strings.Count(string(b), "extract") != 4 {
		t.Fatalf("expected first, failed, repaired and manifest retry: %q %v", b, err)
	}
}

func TestExtractionLockDeadlineAndRelease(t *testing.T) {
	r := &Runner{CacheDir: t.TempDir()}
	sum := strings.Repeat("a", 64)
	lock, err := r.extractionLock("test", sum)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	waiter := &Runner{CacheDir: r.CacheDir, Deadline: time.Now().Add(80 * time.Millisecond)}
	if _, err := waiter.extractionLock("test", sum); !errors.Is(err, ErrTime) {
		t.Fatalf("wait did not honor deadline: %v", err)
	}
	if err := lock.Close(); err != nil {
		t.Fatal(err)
	}
	next, err := r.extractionLock("test", sum)
	if err != nil {
		t.Fatal(err)
	}
	defer next.Close()
	if err := syscall.Flock(int(next.Fd()), syscall.LOCK_UN); err != nil {
		t.Fatal(err)
	}
}

func TestExtractionTimeoutOwnerAllowsWaitingRetry(t *testing.T) {
	bin, log, fail := cacheWorker(t)
	step := filepath.Join(t.TempDir(), "base.step")
	if err := os.WriteFile(step, []byte("source"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fail, []byte("hang"), 0o600); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	first := &Runner{Bin: bin, CacheDir: cache, Deadline: time.Now().Add(time.Second)}
	result := make(chan error, 1)
	go func() { _, _, err := first.Extract(step); result <- err }()
	until := time.Now().Add(900 * time.Millisecond)
	for {
		if _, err := os.Stat(fail); os.IsNotExist(err) {
			break // owner acquired the lock and started its worker
		}
		if time.Now().After(until) {
			t.Fatal("first worker did not start")
		}
		time.Sleep(10 * time.Millisecond)
	}
	second := &Runner{Bin: bin, CacheDir: cache, Deadline: time.Now().Add(5 * time.Second)}
	e, dir, err := second.Extract(step)
	if err != nil || e == nil {
		t.Fatalf("waiting retry failed: %v", err)
	}
	if err := <-result; !errors.Is(err, ErrTime) {
		t.Fatalf("first extraction did not time out: %v", err)
	}
	b, err := os.ReadFile(log)
	if err != nil || strings.Count(string(b), "extract") != 2 {
		t.Fatalf("expected timed-out owner and one retry: %q %v", b, err)
	}
	children, err := os.ReadDir(filepath.Dir(dir))
	if err != nil || len(children) != 1 {
		t.Fatalf("temporary extraction left behind: %v %v", children, err)
	}
}
