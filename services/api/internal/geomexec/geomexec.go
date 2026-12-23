// Package geomexec runs the Python geometry worker as a subprocess. The CLI and the
// benchmarks use it; the service talks to workers through the job queue instead.
package geomexec

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/analysis"
	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
)

type Runner struct {
	Bin      string    // datum-geom executable
	CacheDir string    // extraction cache, keyed by file sha256 and worker algorithm versions
	Deadline time.Time // when to stop every worker; zero means never
	// The longest that one part may take, or zero for no limit.
	PartLimit time.Duration
	// How many parts are checked at the same time, at most. Less than 2 means one after another.
	Jobs    int
	Log     io.Writer // what a person may want to know but a report does not say; nil for nothing
	Calls   int       // subprocess launches, for benchmarks
	MaxRSS  int64     // peak resident memory of any worker process, bytes
	version string
	mu      sync.Mutex // guards Calls and MaxRSS
}

// ErrTime means the worker was stopped because it ran out of time.
var ErrTime = errors.New("ran out of time")

func (r *Runner) left() time.Duration {
	if r.Deadline.IsZero() {
		return math.MaxInt64
	}
	return time.Until(r.Deadline)
}

// Version is a short hash of the worker's algorithm versions and tolerances. It is
// part of every cache key, so a changed algorithm never reuses an old result.
func (r *Runner) Version() (string, error) {
	if r.version != "" {
		return r.version, nil
	}
	out, err := r.run(nil, "version")
	if err != nil {
		return "", fmt.Errorf("datum-geom version: %w: %s", err, lastLine(out))
	}
	sum := sha256.Sum256([]byte(lastLine(out)))
	r.version = hex.EncodeToString(sum[:])[:12]
	return r.version, nil
}

// findTool returns the geometry tool to run: DATUM_GEOM when it is set, then the one
// "make setup" installed in the checkout that exe was built in, then the one on PATH.
// It never looks in the current directory, which may belong to an untrusted repository.
func findTool(exe string) string {
	if bin := os.Getenv("DATUM_GEOM"); bin != "" {
		return bin
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		if root, ok := strings.CutSuffix(filepath.Dir(real), filepath.FromSlash("/services/api/bin")); ok {
			bin := filepath.Join(root, "workers/geometry/.venv/bin/datum-geom")
			if _, err := os.Stat(bin); err == nil {
				return bin
			}
		}
	}
	return "datum-geom"
}

func New() *Runner {
	exe, _ := os.Executable() // empty on failure, which leaves DATUM_GEOM and PATH
	cache := os.Getenv("DATUM_CACHE")
	if cache == "" {
		d, _ := os.UserCacheDir()
		cache = filepath.Join(d, "datum")
	}
	return &Runner{Bin: findTool(exe), CacheDir: cache, Jobs: runtime.GOMAXPROCS(0), Log: os.Stderr}
}

func FileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Extract returns the extraction for a STEP file and the directory holding its
// artifacts. Results are cached by file content.
func (r *Runner) Extract(step string) (*extraction.Extraction, string, error) {
	sum, err := FileSHA256(step)
	if err != nil {
		return nil, "", err
	}
	v, err := r.Version()
	if err != nil {
		return nil, "", err
	}
	dir := filepath.Join(r.CacheDir, "extract", v, sum)
	if e, err := extraction.Load(filepath.Join(dir, "extraction.json")); err == nil {
		return e, dir, nil
	}
	tmp := dir + ".tmp"
	os.RemoveAll(tmp)
	if err := os.MkdirAll(tmp, 0o755); err != nil {
		return nil, "", err
	}
	out, err := r.run(nil, "extract", step, tmp)
	if err != nil {
		os.RemoveAll(tmp)
		if errors.Is(err, ErrTime) {
			return nil, "", fmt.Errorf("reading %s: %w", filepath.Base(step), err)
		}
		return nil, "", fmt.Errorf("extract %s: %w: %s", filepath.Base(step), err, lastLine(out))
	}
	os.RemoveAll(dir)
	if err := os.Rename(tmp, dir); err != nil {
		return nil, "", err
	}
	e, err := extraction.Load(filepath.Join(dir, "extraction.json"))
	return e, dir, err
}

// ExtractPair reads the old and the new file, at the same time when there is memory for both.
func (r *Runner) ExtractPair(base, head string) (e [2]*extraction.Extraction, dir [2]string, err error) {
	var errs [2]error
	var need int64
	for _, step := range []string{base, head} {
		if f, err := os.Stat(step); err == nil {
			need += readMemory + readFactor*f.Size()
		}
	}
	a, _ := FileSHA256(base)
	b, _ := FileSHA256(head)
	if _, err := r.Version(); err != nil { // both need it
		return e, dir, err
	}
	var both sync.WaitGroup
	for i, step := range []string{base, head} {
		read := func() { e[i], dir[i], errs[i] = r.Extract(step) }
		if r.Jobs > 1 && a != b && need <= freeMemory() {
			both.Go(read)
		} else if read(); errs[i] != nil {
			break
		}
	}
	both.Wait()
	return e, dir, cmp.Or(errs[0], errs[1])
}

func lastLine(b []byte) string {
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	return lines[len(lines)-1]
}

// Batch sends a JSON request to a batch subcommand and decodes the last stdout line.
func (r *Runner) Batch(sub string, req any, resp any) error {
	b, err := json.Marshal(req)
	if err != nil {
		return err
	}
	out, err := r.run(b, sub, "-")
	if err != nil {
		return fmt.Errorf("%s: %w: %s", sub, err, lastLine(out))
	}
	return json.Unmarshal([]byte(lastLine(out)), resp)
}

// Executor implements analysis.Executor with batch subprocess calls.
type Executor struct {
	R        *Runner
	GeomDirs []string
}

func (x Executor) Parts(tasks []analysis.PartTask) (map[string]json.RawMessage, error) {
	var resp struct {
		Results []struct {
			Key    string          `json:"key"`
			Result json.RawMessage `json:"result"`
		} `json:"results"`
	}
	if err := x.R.Batch("parts", map[string]any{"geom_dirs": x.GeomDirs, "tasks": tasks}, &resp); err != nil {
		return nil, err
	}
	out := map[string]json.RawMessage{}
	for _, r := range resp.Results {
		out[r.Key] = r.Result
	}
	return out, nil
}

func (x Executor) Pairs(tasks []analysis.PairTask) (map[string]analysis.PairResult, error) {
	var resp struct {
		Results []struct {
			Key string `json:"key"`
			analysis.PairResult
		} `json:"results"`
	}
	if err := x.R.Batch("interfere", map[string]any{"geom_dirs": x.GeomDirs, "tasks": tasks}, &resp); err != nil {
		return nil, err
	}
	out := map[string]analysis.PairResult{}
	for _, r := range resp.Results {
		out[r.Key] = r.PairResult
	}
	return out, nil
}

// Versions reads the worker's algorithm versions and tolerances.
func (r *Runner) Versions() (analysis.Versions, error) {
	out, err := r.run(nil, "version")
	if err != nil {
		return analysis.Versions{}, err
	}
	var v struct {
		Algo   map[string]string `json:"algo"`
		LinTol float64           `json:"lin_tol"`
		VolTol float64           `json:"vol_abs_tol"`
	}
	if err := json.Unmarshal([]byte(lastLine(out)), &v); err != nil {
		return analysis.Versions{}, err
	}
	return analysis.Versions{PartProps: v.Algo["part_props"], Interference: v.Algo["interference"], LinTol: v.LinTol, VolTol: v.VolTol}, nil
}
