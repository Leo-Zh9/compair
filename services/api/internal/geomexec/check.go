package geomexec

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/diff"
)

// Equivalence implements diff.Equivalence over B-rep files in GeomDirs.
type Equivalence struct {
	R        *Runner
	GeomDirs []string
}

// task is one pair of parts to decide, or to explain when it has evidence.
type task struct {
	pair     diff.GeomPair
	size     int64
	evidence map[string]any
	had      time.Duration // how long it ran before it was stopped
	crashed  bool          // it ended a worker before
}

// checks hands out the tasks of one file. What comes first: a result for every pair, then what
// changed in those that are different, then another try for the ones that ran out of time. So a
// pair that hangs holds up neither the results nor the explanations of the others.
type checks struct {
	Equivalence
	sync.Mutex
	change  *sync.Cond
	workers int
	decide  []task // largest first
	explain []task
	again   []task // stopped to leave time for the others
	alone   []task // ended a worker, perhaps because the memory was full
	running int
	loaded  int // workers that hold memory
	out     map[diff.GeomPair]diff.GeomResult
	err     error
}

// Compare decides every pair, several at the same time. The result does not depend on how many.
// With a deadline, a pair gets a quarter of the time that is left while others wait, so that a
// few that hang cannot use it up. The stopped ones share what is left at the end, if that is
// more than they had. Otherwise they are inconclusive. The limits never change the result of a
// pair that finishes.
func (q Equivalence) Compare(pairs []diff.GeomPair) (map[diff.GeomPair]diff.GeomResult, error) {
	c := &checks{Equivalence: q, out: map[diff.GeomPair]diff.GeomResult{}}
	c.change = sync.NewCond(c)
	for _, p := range pairs {
		c.decide = append(c.decide, task{pair: p, size: q.size(p.Base) + q.size(p.Head)})
	}
	sort.SliceStable(c.decide, func(i, j int) bool { return c.decide[i].size > c.decide[j].size })
	c.workers = max(1, min(q.R.Jobs, len(pairs), int(freeMemory()/workerMemory)))
	var all sync.WaitGroup
	for range c.workers {
		all.Go(c.work)
	}
	all.Wait()
	return c.out, c.err
}

func (q Equivalence) size(geometry string) int64 {
	for _, d := range q.GeomDirs {
		if f, err := os.Stat(filepath.Join(d, geometry+".brep")); err == nil {
			return f.Size()
		}
	}
	return 0
}

// take waits for the next task and says how long it may run. unload ends the caller's worker,
// which gives its memory back. A pair that ended a worker is tried again when no other worker
// holds memory.
func (c *checks) take(unload func()) (t task, limit time.Duration, ok bool) {
	c.Lock()
	defer c.Unlock()
	pop := func(from *[]task) task {
		t := (*from)[0]
		*from = (*from)[1:]
		return t
	}
	for {
		waiting := len(c.decide) + len(c.explain) + len(c.again)
		limit = c.R.left()
		switch {
		case c.err != nil:
			return t, 0, false
		case len(c.decide) > 0:
			t = pop(&c.decide)
		case len(c.explain) > 0:
			if t = pop(&c.explain); limit <= 0 {
				continue
			}
		case len(c.again) > 0:
			limit /= time.Duration((len(c.again) + c.workers - 1) / c.workers)
			if t = pop(&c.again); limit <= t.had {
				c.out[t.pair] = timedOut()
				continue
			}
		case len(c.alone) > 0:
			unload()
			if c.running > 0 || c.loaded > 0 {
				c.change.Wait()
				continue
			}
			t = pop(&c.alone)
		case c.running > 0:
			c.change.Wait()
			continue
		default:
			c.change.Broadcast()
			return t, 0, false
		}
		if waiting > 1 && t.had == 0 {
			limit /= 4
		}
		if c.R.PartLimit > 0 {
			limit = min(limit, c.R.PartLimit)
		}
		c.running++
		return t, limit, true
	}
}

func timedOut() diff.GeomResult {
	return diff.GeomResult{State: "inconclusive", Evidence: map[string]any{diff.TimedOut: true}}
}

// done keeps the result of a task, or decides what happens after it failed.
func (c *checks) done(t task, limit time.Duration, g diff.GeomResult, err error) {
	c.Lock()
	defer c.Unlock()
	defer c.change.Broadcast()
	c.running--
	switch {
	case err == nil && t.evidence != nil:
		c.out[t.pair] = diff.GeomResult{State: "different", Evidence: g.Evidence}
	case err == nil:
		if c.out[t.pair] = g; g.State == "different" {
			c.explain = append(c.explain, task{pair: t.pair, evidence: g.Evidence})
		}
	case t.evidence != nil: // still different, only without an explanation
		if !errors.Is(err, ErrTime) {
			t.evidence["explain_error"] = err.Error()
		}
	case errors.Is(err, ErrTime) && (t.had > 0 || c.R.PartLimit > 0 && limit == c.R.PartLimit):
		c.out[t.pair] = timedOut()
	case errors.Is(err, ErrTime):
		t.had = limit
		c.again = append(c.again, t)
	case t.crashed:
		c.out[t.pair] = diff.GeomResult{State: "inconclusive", Evidence: map[string]any{"reason": "the check crashed twice: " + err.Error()}}
	default:
		t.crashed = true
		c.alone = append(c.alone, t)
		if c.R.Log != nil {
			fmt.Fprintf(c.R.Log, "datum: the check of %.12s and %.12s crashed (%s) and is tried again alone\n", t.pair.Base, t.pair.Head, err)
		}
	}
}

// work runs tasks one after another in one worker process, and starts a new one after a failure.
func (c *checks) work() {
	var p *process
	unload := func() { // with the lock held
		if p != nil {
			p.kill()
			p = nil
			c.loaded--
			c.change.Broadcast()
		}
	}
	defer func() {
		c.Lock()
		unload()
		c.Unlock()
	}()
	for {
		t, limit, ok := c.take(unload)
		if !ok {
			return
		}
		var g diff.GeomResult
		var err error
		if p == nil {
			c.Lock()
			c.loaded++
			c.Unlock()
			if p, err = c.R.startChecker(); err != nil {
				c.Lock()
				c.loaded--
				c.change.Broadcast()
				if !errors.Is(err, ErrTime) {
					c.err = err // it cannot work at all, so this says nothing about the pair
				}
				c.Unlock()
			}
		}
		if err == nil {
			g, err = p.ask(c.GeomDirs, t, limit)
			if err != nil || p.gone() {
				c.Lock()
				unload()
				c.Unlock()
			}
		}
		c.done(t, limit, g, err)
	}
}

// answer is a line of the worker. Ready comes once at the start, and done after each request.
type answer struct {
	Base  string `json:"base"`
	Head  string `json:"head"`
	Ready bool   `json:"ready"`
	Done  bool   `json:"done"`
	diff.GeomResult
}

func (r *Runner) startChecker() (*process, error) {
	p, err := r.start("equivalence", "-")
	if err != nil {
		return nil, err
	}
	timer := time.NewTimer(r.left())
	defer timer.Stop()
	for {
		line, err := p.next(timer.C)
		if errors.Is(err, ErrTime) {
			return nil, err
		}
		if err != nil {
			return nil, fmt.Errorf("equivalence: %w: %s", err, lastLine(append(p.out, p.stderr.Bytes()...)))
		}
		var a answer
		if json.Unmarshal(line, &a) == nil && a.Ready {
			return p, nil
		}
	}
}

// ask has the worker do one task. A result counts even if the worker fails right after it.
func (p *process) ask(dirs []string, t task, limit time.Duration) (g diff.GeomResult, err error) {
	pair := map[string]any{"base": t.pair.Base, "head": t.pair.Head}
	if t.evidence != nil {
		pair["evidence"] = t.evidence
	}
	b, err := json.Marshal(map[string]any{"geom_dirs": dirs, "pairs": []any{pair}})
	if err != nil {
		return g, err
	}
	go p.in.Write(append(b, '\n')) // a worker that ended shows below
	timer := time.NewTimer(limit)
	defer timer.Stop()
	for found := false; ; {
		line, err := p.next(timer.C)
		if err != nil && found {
			return g, nil
		}
		if errors.Is(err, ErrTime) {
			return g, err
		}
		if err != nil {
			said := lastLine(p.stderr.Bytes())
			if err == io.EOF {
				err = errors.New("the worker ended")
			}
			if said != "" {
				err = fmt.Errorf("%w: %s", err, said)
			}
			return g, err
		}
		// The kernel can print messages of its own between the answers.
		var a answer
		if json.Unmarshal(line, &a) != nil {
			continue
		}
		if a.Done {
			if !found {
				return g, errors.New("the worker returned no result")
			}
			return g, nil
		}
		if a.Base == t.pair.Base && a.Head == t.pair.Head {
			g, found = a.GeomResult, true
		}
	}
}

const (
	// What one worker needs at most: 0.7 GB was measured on large assemblies.
	workerMemory = 1 << 30
	// Reading a STEP file takes 0.3 GB and about ten times its size.
	readMemory, readFactor = 300 << 20, 10
)

// freeMemory is what the machine, or the container around this process, can still give, in bytes.
var freeMemory = func() int64 {
	free := int64(math.MaxInt64)
	if b, err := os.ReadFile("/proc/meminfo"); err == nil {
		var kb int64
		if _, after, ok := bytes.Cut(b, []byte("MemAvailable:")); ok {
			if _, err := fmt.Sscan(string(after), &kb); err == nil {
				free = kb << 10
			}
		}
	}
	if limit, err := os.ReadFile("/sys/fs/cgroup/memory.max"); err == nil {
		used, _ := os.ReadFile("/sys/fs/cgroup/memory.current")
		var m, u int64
		if _, err := fmt.Sscan(string(limit), &m); err == nil {
			fmt.Sscan(string(used), &u)
			free = min(free, max(0, m-u))
		}
	}
	return free
}
