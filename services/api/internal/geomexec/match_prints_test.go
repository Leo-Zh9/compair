package geomexec

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSafeCacheToken(t *testing.T) {
	for _, ok := range []string{"abc123", "SHA-256", "1", "a0-b9"} {
		if !safeCacheToken(ok) {
			t.Errorf("expected safeCacheToken(%q) = true", ok)
		}
	}
	for _, bad := range []string{"", ".", "..", "a_b", "a/b", "a\\b", "a b", "a:b", "a\x00b"} {
		if safeCacheToken(bad) {
			t.Errorf("expected safeCacheToken(%q) = false", bad)
		}
	}
}

func TestPrintMatchCacheAllowlistAndValidation(t *testing.T) {
	dir := t.TempDir()
	r := &Runner{CacheDir: dir, printMatchVer: "7"}
	k := PrintMatchKey{Brep: "brep1", STLBlob: "blob1"}
	path := r.printMatchCachePath(k, "7")
	if want := filepath.Join(dir, "stl-match-1", "7", "brep1_blob1.json"); path != want {
		t.Fatalf("got cache path %q, want %q", path, want)
	}
	// Underscore in token disables cache path to prevent collision.
	if got := r.printMatchCachePath(PrintMatchKey{Brep: "a_b", STLBlob: "c"}, "7"); got != "" {
		t.Fatalf("expected empty cache path for underscore token, got %q", got)
	}

	okMM := 0.15
	overMM := 0.1501
	negMM := -0.01
	for _, valid := range []PrintMatchResult{
		{State: "matched", MaxMM: &okMM},
		{State: "not_proven"},
		{State: "mirrored"},
		{State: "no_match"},
	} {
		writePrintMatchCache(path, valid)
		got, ok := readPrintMatchCache(path)
		if !ok || got.State != valid.State {
			t.Errorf("expected cached verdict %+v to round-trip, got ok=%v res=%+v", valid, ok, got)
		}
		os.Remove(path)
	}
	for _, invalid := range []PrintMatchResult{
		{State: "not_checked", Reason: "timeout"},
		{State: "bogus"},
		{State: "matched", MaxMM: nil},
		{State: "matched", MaxMM: &overMM},
		{State: "matched", MaxMM: &negMM},
	} {
		writePrintMatchCache(path, invalid)
		if _, err := os.Stat(path); err == nil {
			t.Errorf("invalid verdict %+v must not be written to cache", invalid)
			os.Remove(path)
		}
	}
}

func writeMockTool(t *testing.T, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "compair-geom")
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestMatchPrintsDynamicAlgoAndCache(t *testing.T) {
	tool := writeMockTool(t, `
case $1 in
version) echo '{"algo":{"print_match":"42"}}' ;;
match-prints) python3 -c 'import json,sys
req=json.load(sys.stdin)
for p in req["pairs"]:
    print(json.dumps({"brep":p["brep"],"stl_blob":p["stl_blob"],"state":"matched","max_mm":0.02}), flush=True)
' ;;
esac
`)
	cache := t.TempDir()
	r := &Runner{Bin: tool, CacheDir: cache}
	pairs := []PrintMatchPair{{Brep: "b1", STLBlob: "s1", STLPath: "/tmp/s1.stl"}}
	res, err := r.MatchPrints(nil, pairs)
	if err != nil {
		t.Fatal(err)
	}
	if got := res[PrintMatchKey{"b1", "s1"}]; got.State != "matched" || got.MaxMM == nil || *got.MaxMM != 0.02 {
		t.Fatalf("unexpected result: %+v", got)
	}
	if _, err := os.Stat(filepath.Join(cache, "stl-match-1", "42", "b1_s1.json")); err != nil {
		t.Fatalf("expected cache entry under dynamic algo 42: %v", err)
	}
	// Second run must hit cache without calling match-prints.
	before := r.Calls
	if _, err := r.MatchPrints(nil, pairs); err != nil {
		t.Fatal(err)
	}
	if r.Calls != before {
		t.Fatalf("expected cache hit with no extra subprocess call, before=%d after=%d", before, r.Calls)
	}
}

func TestCachesAreKeyedByKernel(t *testing.T) {
	keys := map[string]bool{}
	for _, kernel := range []string{"8.0.1.1.0", "8.0.1.2.0"} {
		r := &Runner{Bin: writeMockTool(t, `echo '{"algo":{"print_match":"1"},"kernel":"`+kernel+`"}'`)}
		v, err := r.Version()
		if err != nil {
			t.Fatal(err)
		}
		keys[v], keys[r.PrintMatchVersion()] = true, true
	}
	if len(keys) != 4 || !keys["1-8-0-1-2-0"] {
		t.Fatalf("two kernels share a cache key: %v", keys)
	}
}

func TestMatchPrintsRejectsInvalidMatchedDistance(t *testing.T) {
	tool := writeMockTool(t, `
case $1 in
version) echo '{"algo":{"print_match":"1"}}' ;;
match-prints) python3 -c 'import json,sys
req=json.load(sys.stdin)
for p in req["pairs"]:
    print(json.dumps({"brep":p["brep"],"stl_blob":p["stl_blob"],"state":"matched","max_mm":0.16}), flush=True)
' ;;
esac
`)
	cache := t.TempDir()
	r := &Runner{Bin: tool, CacheDir: cache}
	res, err := r.MatchPrints(nil, []PrintMatchPair{{Brep: "b1", STLBlob: "s1", STLPath: "/tmp/s1.stl"}})
	if err != nil {
		t.Fatal(err)
	}
	if got := res[PrintMatchKey{"b1", "s1"}]; got.State != "not_checked" {
		t.Fatalf("expected invalid matched distance to downgrade to not_checked, got %+v", got)
	}
	if _, err := os.Stat(filepath.Join(cache, "stl-match-1", "1", "b1_s1.json")); err == nil {
		t.Fatalf("invalid matched distance must not be cached")
	}
}

func TestMatchPrintsPartialOutOfOrderAndCrash(t *testing.T) {
	t.Run("out of order rejected", func(t *testing.T) {
		tool := writeMockTool(t, `
case $1 in
version) echo '{}' ;;
match-prints) python3 -c 'import json,sys
req=json.load(sys.stdin)
for p in reversed(req["pairs"]):
    print(json.dumps({"brep":p["brep"],"stl_blob":p["stl_blob"],"state":"no_match"}), flush=True)
' ;;
esac
`)
		r := &Runner{Bin: tool, CacheDir: t.TempDir()}
		res, err := r.MatchPrints(nil, []PrintMatchPair{
			{Brep: "b1", STLBlob: "s1"}, {Brep: "b2", STLBlob: "s2"},
		})
		if err == nil {
			t.Fatal("expected error when worker responds out of order")
		}
		if res[PrintMatchKey{"b2", "s2"}].State != "not_checked" {
			t.Errorf("expected out-of-order pair b2 to be rejected as not_checked, got %+v", res[PrintMatchKey{"b2", "s2"}])
		}
	})

	t.Run("partial output and crash mid-batch", func(t *testing.T) {
		tool := writeMockTool(t, `
case $1 in
version) echo '{}' ;;
match-prints) python3 -c 'import json,sys
req=json.load(sys.stdin)
p=req["pairs"][0]
print(json.dumps({"brep":p["brep"],"stl_blob":p["stl_blob"],"state":"no_match"}), flush=True)
sys.exit(2)
' ;;
esac
`)
		r := &Runner{Bin: tool, CacheDir: t.TempDir()}
		res, err := r.MatchPrints(nil, []PrintMatchPair{
			{Brep: "b1", STLBlob: "s1"}, {Brep: "b2", STLBlob: "s2"},
		})
		if err == nil {
			t.Fatal("expected error on mid-batch crash")
		}
		if res[PrintMatchKey{"b1", "s1"}].State != "no_match" {
			t.Fatalf("expected first completed pair preserved, got %+v", res[PrintMatchKey{"b1", "s1"}])
		}
		if res[PrintMatchKey{"b2", "s2"}].State != "not_checked" {
			t.Fatalf("expected second pair not_checked, got %+v", res[PrintMatchKey{"b2", "s2"}])
		}
	})

	t.Run("partial clean exit marks remaining not_checked", func(t *testing.T) {
		tool := writeMockTool(t, `
case $1 in
version) echo '{}' ;;
match-prints) python3 -c 'import json,sys
req=json.load(sys.stdin)
if req["pairs"][0]["brep"] == "b1":
    p=req["pairs"][0]
    print(json.dumps({"brep":p["brep"],"stl_blob":p["stl_blob"],"state":"no_match"}), flush=True)
' ;;
esac
`)
		r := &Runner{Bin: tool, CacheDir: t.TempDir()}
		res, err := r.MatchPrints(nil, []PrintMatchPair{
			{Brep: "b1", STLBlob: "s1"}, {Brep: "b2", STLBlob: "s2"},
		})
		if err == nil {
			t.Fatal("expected error when worker omits remaining pair")
		}
		if res[PrintMatchKey{"b1", "s1"}].State != "no_match" || res[PrintMatchKey{"b2", "s2"}].State != "not_checked" {
			t.Fatalf("unexpected results: %+v", res)
		}
	})
}

func TestMatchPrintsTimeoutAndExpiredDeadline(t *testing.T) {
	t.Run("per-pair timeout continues to next pair", func(t *testing.T) {
		tool := writeMockTool(t, `
case $1 in
version) echo '{}' ;;
match-prints) python3 -c 'import json,sys,time
req=json.load(sys.stdin)
for p in req["pairs"]:
    if p["brep"] == "slow":
        time.sleep(30)
    print(json.dumps({"brep":p["brep"],"stl_blob":p["stl_blob"],"state":"no_match"}), flush=True)
' ;;
esac
`)
		r := &Runner{
			Bin:              tool,
			CacheDir:         t.TempDir(),
			Deadline:         time.Now().Add(5 * time.Second),
			printPairTimeout: 200 * time.Millisecond,
		}
		res, err := r.MatchPrints(nil, []PrintMatchPair{
			{Brep: "slow", STLBlob: "s1"}, {Brep: "fast", STLBlob: "s2"},
		})
		if !errors.Is(err, ErrTime) {
			t.Fatalf("expected ErrTime, got %v", err)
		}
		if res[PrintMatchKey{"slow", "s1"}].State != "not_checked" || res[PrintMatchKey{"slow", "s1"}].Reason != "timeout" {
			t.Fatalf("expected slow pair not_checked/timeout, got %+v", res[PrintMatchKey{"slow", "s1"}])
		}
		if res[PrintMatchKey{"fast", "s2"}].State != "no_match" {
			t.Fatalf("expected fast pair to complete after slow timed out, got %+v", res[PrintMatchKey{"fast", "s2"}])
		}
	})

	t.Run("expired deadline never launches worker", func(t *testing.T) {
		r := &Runner{Bin: "/nonexistent/compair-geom", CacheDir: t.TempDir(), Deadline: time.Now().Add(-time.Second)}
		res, err := r.MatchPrints(nil, []PrintMatchPair{{Brep: "b1", STLBlob: "s1"}})
		if !errors.Is(err, ErrTime) {
			t.Fatalf("expected ErrTime, got %v", err)
		}
		if r.Calls != 0 {
			t.Fatalf("expected 0 worker calls with expired deadline, got %d", r.Calls)
		}
		if got := res[PrintMatchKey{"b1", "s1"}]; got.State != "not_checked" || got.Reason != "timeout" {
			t.Fatalf("unexpected result: %+v", got)
		}
	})
}
