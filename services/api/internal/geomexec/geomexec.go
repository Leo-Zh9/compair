// Package geomexec runs the Python geometry worker as a subprocess. The CLI and the
// benchmarks use it; the service talks to workers through the job queue instead.
package geomexec

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"

	"github.com/Leo-Zh9/datum/services/api/internal/analysis"
	"github.com/Leo-Zh9/datum/services/api/internal/diff"
	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
)

type Runner struct {
	Bin      string // datum-geom executable
	CacheDir string // extraction cache, keyed by file sha256 and worker algorithm versions
	Calls    int    // subprocess launches, for benchmarks
	MaxRSS   int64  // peak resident memory of any worker process, bytes
	version  string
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
	return &Runner{Bin: findTool(exe), CacheDir: cache}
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
		return nil, "", fmt.Errorf("extract %s: %w: %s", filepath.Base(step), err, lastLine(out))
	}
	os.RemoveAll(dir)
	if err := os.Rename(tmp, dir); err != nil {
		return nil, "", err
	}
	e, err := extraction.Load(filepath.Join(dir, "extraction.json"))
	return e, dir, err
}

func (r *Runner) run(stdin []byte, args ...string) ([]byte, error) {
	r.Calls++
	cmd := exec.Command(r.Bin, args...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if cmd.ProcessState != nil {
		if ru, ok := cmd.ProcessState.SysUsage().(*syscall.Rusage); ok {
			rss := int64(ru.Maxrss)
			if runtime.GOOS == "linux" {
				rss *= 1024
			}
			if rss > r.MaxRSS {
				r.MaxRSS = rss
			}
		}
	}
	if err != nil {
		if cmd.ProcessState == nil { // it never started
			err = fmt.Errorf("run \"make setup\" in the Datum checkout, or set DATUM_GEOM to the datum-geom executable: %w", err)
		}
		return append(out, stderr.Bytes()...), err
	}
	return out, nil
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

// Equivalence implements diff.Equivalence over B-rep files in GeomDirs.
type Equivalence struct {
	R        *Runner
	GeomDirs []string
}

func (q Equivalence) Compare(pairs []diff.GeomPair) (map[diff.GeomPair]diff.GeomResult, error) {
	type p struct {
		Base string `json:"base"`
		Head string `json:"head"`
	}
	req := struct {
		GeomDirs []string `json:"geom_dirs"`
		Pairs    []p      `json:"pairs"`
	}{GeomDirs: q.GeomDirs}
	for _, x := range pairs {
		req.Pairs = append(req.Pairs, p{x.Base, x.Head})
	}
	var resp struct {
		Results []struct {
			Base     string         `json:"base"`
			Head     string         `json:"head"`
			State    string         `json:"state"`
			Evidence map[string]any `json:"evidence"`
		} `json:"results"`
	}
	if err := q.R.Batch("equivalence", req, &resp); err != nil {
		return nil, err
	}
	out := map[diff.GeomPair]diff.GeomResult{}
	for _, x := range resp.Results {
		out[diff.GeomPair{Base: x.Base, Head: x.Head}] = diff.GeomResult{State: x.State, Evidence: x.Evidence}
	}
	return out, nil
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
