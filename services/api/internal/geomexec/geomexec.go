// Package geomexec runs the Python geometry worker as a subprocess. The CLI and the
// benchmarks use it; the service talks to workers through the job queue instead.
package geomexec

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/Leo-Zh9/compair/services/api/internal/analysis"
	"github.com/Leo-Zh9/compair/services/api/internal/diff"
	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
)

type Runner struct {
	Bin              string    // compair-geom executable
	CacheDir         string    // extraction cache, keyed by file sha256 and worker algorithm versions
	Deadline         time.Time // when to stop the worker; zero means never
	Calls            int       // subprocess launches, for benchmarks
	MaxRSS           int64     // peak resident memory of any worker process, bytes
	version          string
	printMatchVer    string
	printPairTimeout time.Duration // optional override for tests; defaults to 30s
}

// ErrTime means the worker was stopped because it ran out of time.
var ErrTime = errors.New("ran out of time")

// Damaged is a file in which something is lost that belongs to a shape or to the assembly.
type Damaged struct{ File, Text string }

func (d *Damaged) Error() string { return filepath.Base(d.File) + ": " + d.Text }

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
		return "", fmt.Errorf("compair-geom version: %w: %s", err, lastLine(out))
	}
	sum := sha256.Sum256([]byte(lastLine(out)))
	r.version = hex.EncodeToString(sum[:])[:12]
	return r.version, nil
}

// findTool returns the geometry tool to run: COMPAIR_GEOM when it is set, then the one
// "make setup" installed in the checkout that exe was built in, then the one on PATH.
// It never looks in the current directory, which may belong to an untrusted repository.
func findTool(exe string) string {
	if bin := os.Getenv("COMPAIR_GEOM"); bin != "" {
		return bin
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		if root, ok := strings.CutSuffix(filepath.Dir(real), filepath.FromSlash("/services/api/bin")); ok {
			bin := filepath.Join(root, "workers/geometry/.venv/bin/compair-geom")
			if _, err := os.Stat(bin); err == nil {
				return bin
			}
		}
	}
	return "compair-geom"
}

func New() *Runner {
	exe, _ := os.Executable() // empty on failure, which leaves COMPAIR_GEOM and PATH
	cache := os.Getenv("COMPAIR_CACHE")
	if cache == "" {
		d, _ := os.UserCacheDir()
		cache = filepath.Join(d, "compair")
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

// extractionLock serializes publishers across CLI processes. Keep the lock
// inode for the life of the cache; unlinking it could split waiting publishers
// onto different inodes. Kernel locks release on process exit, even after SIGKILL.
func (r *Runner) extractionLock(version, sum string) (*os.File, error) {
	dir := filepath.Join(r.CacheDir, "locks", "extract", version)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	fd, err := syscall.Open(filepath.Join(dir, sum+".lock"),
		syscall.O_CREAT|syscall.O_RDWR|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), "extraction lock")
	if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() {
		f.Close()
		return nil, errors.New("invalid extraction lock")
	}
	for {
		if r.left() <= 0 {
			f.Close()
			return nil, ErrTime
		}
		err = syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			return f, nil
		}
		if err != syscall.EWOULDBLOCK && err != syscall.EAGAIN && err != syscall.EINTR {
			f.Close()
			return nil, err
		}
		time.Sleep(min(r.left(), 20*time.Millisecond))
	}
}

// Preserve the extraction parser's format contract. When the worker supplies
// source provenance, it must agree with the cache key. This is structural
// validation, not a checksum audit of every derived artifact.
func loadExtraction(dir, sum string) (*extraction.Extraction, error) {
	info, err := os.Lstat(dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, errors.New("invalid extraction directory")
	}
	manifest := filepath.Join(dir, "extraction.json")
	info, err = os.Lstat(manifest)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxExtractionManifestBytes {
		return nil, errors.New("invalid extraction manifest size or type")
	}
	f, err := os.Open(manifest)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	// Limit even if a file grows after the stat. Never ask the general parser
	// to allocate from an unbounded cached manifest.
	b, err := io.ReadAll(io.LimitReader(f, maxExtractionManifestBytes+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxExtractionManifestBytes {
		return nil, errors.New("extraction manifest exceeded size limit")
	}
	e, err := extraction.Parse(b)
	if err != nil {
		return nil, err
	}
	if e.Source.SHA256 != "" && e.Source.SHA256 != sum {
		return nil, errors.New("extraction source does not match")
	}
	return e, nil
}

// Extract returns the extraction for a STEP file and the directory holding its
// artifacts. Results are cached by file content on a trusted local filesystem.
func (r *Runner) Extract(step string) (*extraction.Extraction, string, error) {
	sum, err := FileSHA256(step)
	if err != nil {
		return nil, "", err
	}
	v, err := r.Version()
	if err != nil {
		return nil, "", err
	}
	v += artifactCacheVersion
	dir := filepath.Join(r.CacheDir, "extract", v, sum)
	if e, err := r.verifiedExtraction(dir, sum); err == nil {
		return e, dir, nil
	} else if unavailableCache(err) {
		return nil, "", err
	}
	lock, err := r.extractionLock(v, sum)
	if err != nil {
		return nil, "", err
	}
	defer lock.Close()
	// Another process may have published while we waited. Never remove a
	// valid final directory, including when other comparisons are using it.
	if e, err := r.verifiedExtraction(dir, sum); err == nil {
		return e, dir, nil
	} else if unavailableCache(err) {
		return nil, "", err
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0o700); err != nil {
		return nil, "", err
	}
	tmp, err := os.MkdirTemp(filepath.Dir(dir), "."+sum+".tmp-")
	if err != nil {
		return nil, "", err
	}
	defer os.RemoveAll(tmp)
	out, err := r.run(nil, "extract", step, tmp)
	if err != nil {
		if errors.Is(err, ErrTime) {
			return nil, "", fmt.Errorf("reading %s: %w", filepath.Base(step), err)
		}
		var said struct {
			Error struct{ Code, Message string }
		}
		if json.Unmarshal([]byte(lastLine(out)), &said) == nil && said.Error.Message != "" {
			if said.Error.Code == "damaged" {
				return nil, "", &Damaged{step, said.Error.Message}
			}
			return nil, "", fmt.Errorf("extract %s: %s", filepath.Base(step), said.Error.Message)
		}
		return nil, "", fmt.Errorf("extract %s: %w: %s", filepath.Base(step), err, lastLine(out))
	}
	e, err := loadExtraction(tmp, sum)
	if err != nil {
		return nil, "", fmt.Errorf("invalid extraction output: %w", err)
	}
	if err := r.writeArtifactEvidence(tmp, e); err != nil {
		return nil, "", fmt.Errorf("invalid extraction artifacts: %w", err)
	}
	// Only a corrupt previous directory is eligible for replacement. Publish
	// the entire verified directory with one same-filesystem rename.
	if prior, err := r.verifiedExtraction(dir, sum); err == nil {
		return prior, dir, nil
	} else if unavailableCache(err) {
		return nil, "", err
	}
	if err := os.RemoveAll(dir); err != nil {
		return nil, "", err
	}
	if err := os.Rename(tmp, dir); err != nil {
		return nil, "", err
	}
	return e, dir, nil
}

func (r *Runner) run(stdin []byte, args ...string) ([]byte, error) {
	return r.runLines(stdin, r.left, func([]byte) bool { return false }, args...)
}

// lineWriter keeps what the worker prints and hands on every finished line.
type lineWriter struct {
	out   []byte
	sent  int
	lines chan []byte
}

func (w *lineWriter) Write(p []byte) (int, error) {
	w.out = append(w.out, p...)
	for {
		n := bytes.IndexByte(w.out[w.sent:], '\n') + 1
		if n == 0 {
			return len(p), nil
		}
		w.lines <- w.out[w.sent : w.sent+n]
		w.sent += n
	}
}

// runLines runs the worker for as long as patience says. read gets every line it prints and
// says whether that was progress, which starts the wait anew. A kernel call that hangs also
// blocks Python's own timers and signal handlers, so the limit is enforced from here. The
// worker gets its own process group: whatever it started ends with it.
func (r *Runner) runLines(stdin []byte, patience func() time.Duration, read func(line []byte) bool, args ...string) ([]byte, error) {
	r.Calls++
	cmd := exec.Command(r.Bin, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var stderr bytes.Buffer
	stdout := &lineWriter{lines: make(chan []byte)}
	cmd.Stdout, cmd.Stderr = stdout, &stderr
	// Signals sent to this process or its group do not reach the worker's group.
	stop := make(chan os.Signal, 1)
	for _, s := range []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP} {
		if !signal.Ignored(s) { // nohup
			signal.Notify(stop, s)
		}
	}
	defer signal.Stop(stop)
	err := cmd.Start()
	if err == nil {
		err = wait(cmd, stdout.lines, patience, read, stop)
	}
	out := stdout.out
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
			err = fmt.Errorf("run \"make setup\" in the compair checkout, or set COMPAIR_GEOM to the compair-geom executable: %w", err)
		}
		return append(out, stderr.Bytes()...), err
	}
	return out, nil
}

func wait(cmd *exec.Cmd, lines <-chan []byte, patience func() time.Duration, read func([]byte) bool, stop <-chan os.Signal) error {
	end := func() { syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	timedOut := false
	timer := time.NewTimer(patience())
	defer timer.Stop()
	for {
		select {
		case line := <-lines:
			if read(line) {
				timer.Reset(patience())
			}
		case <-timer.C:
			timedOut = true
			end()
		case s := <-stop:
			end()
			signal.Reset(s)
			syscall.Kill(os.Getpid(), s.(syscall.Signal))
			select {} // the signal ends this process
		case err := <-done:
			if timedOut {
				return ErrTime
			}
			return err
		}
	}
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

// Compare checks one pair after another in one worker. With a deadline, a pair gets a
// quarter of the time that is left, so that a few that hang cannot use it up. This holds for
// the last one too, because the others wait for their explanations. The stopped ones share
// what is left at the end, if that is more than they had. Otherwise they are inconclusive.
// The limits never change the result of a pair that finishes.
func (q Equivalence) Compare(pairs []diff.GeomPair) (map[diff.GeomPair]diff.GeomResult, error) {
	type p struct {
		Base string `json:"base"`
		Head string `json:"head"`
	}
	out := map[diff.GeomPair]diff.GeomResult{}
	had := map[diff.GeomPair]time.Duration{}
	queue := slices.Clone(pairs)
	var share time.Duration
	next := func() time.Duration {
		parts := max(len(queue), 1)
		if len(queue) > 0 && len(pairs) > 1 && had[queue[0]] == 0 {
			parts = 4
		}
		share = q.R.left() / time.Duration(parts)
		return share
	}
	read := func(line []byte) bool {
		var x struct {
			p
			diff.GeomResult
		}
		// The kernel can print messages of its own between the results.
		if len(queue) == 0 || json.Unmarshal(line, &x) != nil || queue[0] != (diff.GeomPair{Base: x.Base, Head: x.Head}) {
			return false
		}
		out[queue[0]], queue = x.GeomResult, queue[1:]
		return true
	}
	asked := map[diff.GeomPair]bool{}
	for named := false; len(queue) > 0; {
		if had[queue[0]] > 0 && !named {
			// Only stopped pairs are left. They may never finish, so the others do not wait for
			// them, but leave them half of the time.
			named = true
			if err := q.explain(pairs, out, asked, q.R.left()/2); err != nil {
				return nil, err
			}
		}
		if next() <= had[queue[0]] {
			out[queue[0]] = diff.GeomResult{State: "inconclusive", Evidence: map[string]any{diff.TimedOut: true}}
			queue = queue[1:]
			continue
		}
		req := struct {
			GeomDirs []string `json:"geom_dirs"`
			Pairs    []p      `json:"pairs"`
		}{GeomDirs: q.GeomDirs}
		for i, x := range queue {
			if i > 0 && had[x] > 0 {
				break // whether to try this one again depends on what the others leave
			}
			req.Pairs = append(req.Pairs, p{x.Base, x.Head})
		}
		later := len(queue) - len(req.Pairs)
		b, err := json.Marshal(req)
		if err != nil {
			return nil, err
		}
		output, err := q.R.runLines(b, next, read, "equivalence", "-")
		switch {
		case err != nil && !errors.Is(err, ErrTime):
			return nil, fmt.Errorf("equivalence: %w: %s", err, lastLine(output))
		case len(queue) == later:
		case err == nil:
			return nil, fmt.Errorf("equivalence: the worker returned no result for %d of %d part pairs", len(queue)-later, len(pairs))
		case had[queue[0]] > 0: // stopped twice
			had[queue[0]] = math.MaxInt64
		default:
			had[queue[0]] = share
			queue = append(queue[1:], queue[0])
		}
	}
	return out, q.explain(pairs, out, asked, 0)
}

// explain adds what changed, such as a new hole, to the pairs that are different and were not
// asked about before. It takes the time that is left, but for what it has to keep. One pair gets
// at most a quarter of it while others wait. A pair without an explanation is still different.
func (q Equivalence) explain(pairs []diff.GeomPair, out map[diff.GeomPair]diff.GeomResult, asked map[diff.GeomPair]bool, keep time.Duration) error {
	type p struct {
		Base     string         `json:"base"`
		Head     string         `json:"head"`
		Evidence map[string]any `json:"evidence"`
	}
	var queue []p
	for _, x := range pairs {
		if g := out[x]; g.State == "different" && !asked[x] {
			queue = append(queue, p{x.Base, x.Head, g.Evidence})
		}
	}
	free := func() time.Duration { return q.R.left() - keep }
	patience := func() time.Duration {
		if len(queue) > 1 {
			return free() / 4
		}
		return free()
	}
	done := func() {
		asked[diff.GeomPair{Base: queue[0].Base, Head: queue[0].Head}] = true
		queue = queue[1:]
	}
	read := func(line []byte) bool {
		var x p
		if len(queue) == 0 || json.Unmarshal(line, &x) != nil || x.Base != queue[0].Base || x.Head != queue[0].Head {
			return false
		}
		out[diff.GeomPair{Base: x.Base, Head: x.Head}] = diff.GeomResult{State: "different", Evidence: x.Evidence}
		done()
		return true
	}
	for failed := 0; len(queue) > 0 && free() > 0 && failed < 3; {
		b, err := json.Marshal(map[string]any{"geom_dirs": q.GeomDirs, "pairs": queue})
		if err != nil {
			return err
		}
		before := len(queue)
		output, err := q.R.runLines(b, patience, read, "explain", "-")
		if len(queue) == 0 {
			break
		}
		if len(queue) < before {
			failed = 0
		}
		if !errors.Is(err, ErrTime) { // a pair that crashes the kernel, or a worker that does not work at all
			failed++
			queue[0].Evidence["explain_error"] = lastLine(output)
		}
		done()
	}
	return nil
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

// PrintMatchAlgo is the fallback when compair-geom version does not advertise algo.print_match.
// Authoritative value lives in workers/geometry/compair_geom/stl_match.py (PRINT_MATCH_ALGO).
const PrintMatchAlgo = "1"

// PrintMatchTolMM matches PRINT_TOL_MM in workers/geometry/compair_geom/stl_match.py.
const PrintMatchTolMM = 0.15

// PrintMatchPair identifies one B-rep geometry and one STL file to compare surface-over-surface.
type PrintMatchPair struct {
	Brep    string `json:"brep"`
	STLPath string `json:"stl_path"`
	STLBlob string `json:"stl_blob"`
}

// PrintMatchKey identifies a content-addressed print-match result.
type PrintMatchKey struct {
	Brep    string
	STLBlob string
}

// PrintMatchResult is the verdict returned by compair-geom match-prints for one pair.
type PrintMatchResult struct {
	State       string   `json:"state"` // matched | not_proven | mirrored | no_match | not_checked
	MaxMM       *float64 `json:"max_mm,omitempty"`
	MirrorMaxMM *float64 `json:"mirror_max_mm,omitempty"`
	VertexMaxMM *float64 `json:"vertex_max_mm,omitempty"`
	Reason      string   `json:"reason,omitempty"`
}

func safeCacheToken(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '-') {
			return false
		}
	}
	return true
}

func isCacheablePrintState(state string) bool {
	switch state {
	case "matched", "not_proven", "mirrored", "no_match":
		return true
	default:
		return false
	}
}

func isValidPrintResult(res PrintMatchResult) bool {
	if !isCacheablePrintState(res.State) {
		return false
	}
	if res.State == "matched" {
		if res.MaxMM == nil || math.IsNaN(*res.MaxMM) || math.IsInf(*res.MaxMM, 0) || *res.MaxMM < 0 || *res.MaxMM > PrintMatchTolMM {
			return false
		}
	}
	return true
}

// PrintMatchVersion returns the token of the algorithm and the kernel that keys the matcher cache.
func (r *Runner) PrintMatchVersion() string { return r.printMatchAlgo() }

func (r *Runner) printMatchAlgo() string {
	if r.printMatchVer != "" {
		return r.printMatchVer
	}
	r.printMatchVer = PrintMatchAlgo
	if r.left() <= 0 {
		return r.printMatchVer
	}
	out, err := r.run(nil, "version")
	if err != nil {
		return r.printMatchVer
	}
	var v struct {
		Algo   map[string]string `json:"algo"`
		Kernel string            `json:"kernel"`
	}
	if json.Unmarshal([]byte(lastLine(out)), &v) == nil {
		a := v.Algo["print_match"]
		if v.Kernel != "" {
			a += "-" + strings.ReplaceAll(v.Kernel, ".", "-")
		}
		if safeCacheToken(a) {
			r.printMatchVer = a
		}
	}
	return r.printMatchVer
}

func (r *Runner) printMatchCachePath(k PrintMatchKey, algo string) string {
	if r.CacheDir == "" || !safeCacheToken(algo) || !safeCacheToken(k.Brep) || !safeCacheToken(k.STLBlob) {
		return ""
	}
	return filepath.Join(r.CacheDir, "stl-match-1", algo, k.Brep+"_"+k.STLBlob+".json")
}

func readPrintMatchCache(path string) (PrintMatchResult, bool) {
	if path == "" {
		return PrintMatchResult{}, false
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return PrintMatchResult{}, false
	}
	var res PrintMatchResult
	if err := json.Unmarshal(b, &res); err != nil || !isValidPrintResult(res) {
		return PrintMatchResult{}, false
	}
	return res, true
}

func writePrintMatchCache(path string, res PrintMatchResult) {
	if path == "" || !isValidPrintResult(res) {
		return
	}
	b, err := json.Marshal(res)
	if err != nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return
	}
	f, err := os.CreateTemp(filepath.Dir(path), "new-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	if _, err := f.Write(b); err != nil {
		f.Close()
		return
	}
	if err := f.Close(); err != nil {
		return
	}
	os.Rename(f.Name(), path)
}

// MatchPrints checks candidate (B-rep, STL) pairs via the streaming match-prints subcommand.
// Completed allowlisted verdicts are cached under $COMPAIR_CACHE/stl-match-1/<algo>/<brep>_<blob>.json,
// where <algo> comes from compair-geom version (algo.print_match). "not_checked" and invalid verdicts
// are never cached.
func (r *Runner) MatchPrints(geomDirs []string, pairs []PrintMatchPair) (map[PrintMatchKey]PrintMatchResult, error) {
	out := make(map[PrintMatchKey]PrintMatchResult, len(pairs))
	seen := make(map[PrintMatchKey]bool, len(pairs))
	algo := r.printMatchAlgo()
	var queue []PrintMatchPair
	for _, p := range pairs {
		k := PrintMatchKey{Brep: p.Brep, STLBlob: p.STLBlob}
		if seen[k] {
			continue
		}
		seen[k] = true
		if res, ok := readPrintMatchCache(r.printMatchCachePath(k, algo)); ok {
			out[k] = res
			continue
		}
		queue = append(queue, p)
	}
	if len(queue) == 0 {
		return out, nil
	}

	perPairCap := r.printPairTimeout
	if perPairCap <= 0 {
		perPairCap = 30 * time.Second
	}
	patience := func() time.Duration {
		left := r.left()
		if left > perPairCap {
			return perPairCap
		}
		return left
	}
	var lastErr error
	for len(queue) > 0 {
		if r.left() <= 0 {
			for _, p := range queue {
				out[PrintMatchKey{Brep: p.Brep, STLBlob: p.STLBlob}] = PrintMatchResult{State: "not_checked", Reason: "timeout"}
			}
			return out, ErrTime
		}
		req := struct {
			GeomDirs []string         `json:"geom_dirs"`
			Pairs    []PrintMatchPair `json:"pairs"`
		}{GeomDirs: geomDirs, Pairs: queue}
		b, err := json.Marshal(req)
		if err != nil {
			for _, p := range queue {
				out[PrintMatchKey{Brep: p.Brep, STLBlob: p.STLBlob}] = PrintMatchResult{State: "not_checked", Reason: "request error"}
			}
			return out, err
		}
		before := len(queue)
		read := func(line []byte) bool {
			var x struct {
				Brep    string `json:"brep"`
				STLBlob string `json:"stl_blob"`
				PrintMatchResult
			}
			if len(queue) == 0 || json.Unmarshal(line, &x) != nil {
				return false
			}
			k := PrintMatchKey{Brep: x.Brep, STLBlob: x.STLBlob}
			if k != (PrintMatchKey{Brep: queue[0].Brep, STLBlob: queue[0].STLBlob}) || x.State == "" {
				return false
			}
			res := x.PrintMatchResult
			if res.State == "matched" && !isValidPrintResult(res) {
				res = PrintMatchResult{State: "not_checked", Reason: "invalid match distance"}
			}
			out[k] = res
			writePrintMatchCache(r.printMatchCachePath(k, algo), res)
			queue = queue[1:]
			return true
		}
		output, err := r.runLines(b, patience, read, "match-prints", "-")
		if len(queue) == 0 {
			break
		}
		if errors.Is(err, ErrTime) {
			k := PrintMatchKey{Brep: queue[0].Brep, STLBlob: queue[0].STLBlob}
			out[k] = PrintMatchResult{State: "not_checked", Reason: "timeout"}
			lastErr = ErrTime
			queue = queue[1:]
			continue
		}
		if err != nil {
			lastErr = fmt.Errorf("match-prints: %w: %s", err, lastLine(output))
			for _, p := range queue {
				out[PrintMatchKey{Brep: p.Brep, STLBlob: p.STLBlob}] = PrintMatchResult{State: "not_checked", Reason: "worker error"}
			}
			break
		}
		if len(queue) == before {
			lastErr = fmt.Errorf("match-prints: the worker returned no result for %d of %d print pairs", len(queue), len(pairs))
			for _, p := range queue {
				out[PrintMatchKey{Brep: p.Brep, STLBlob: p.STLBlob}] = PrintMatchResult{State: "not_checked", Reason: "no result"}
			}
			break
		}
		// Partial output ended cleanly without answering the remaining pair(s).
		lastErr = fmt.Errorf("match-prints: the worker returned no result for %d of %d print pairs", len(queue), len(pairs))
		for _, p := range queue {
			out[PrintMatchKey{Brep: p.Brep, STLBlob: p.STLBlob}] = PrintMatchResult{State: "not_checked", Reason: "no result"}
		}
		break
	}
	return out, lastErr
}
