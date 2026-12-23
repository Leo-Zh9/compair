package geomexec

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"sync"
	"syscall"
	"time"
)

// live holds the process group of every worker that runs. A kernel call that hangs also blocks
// Python's own timers and signal handlers, so limits and signals are enforced from here. Each
// worker gets its own group: whatever it started ends with it.
var live = struct {
	sync.Mutex
	groups map[int]bool
	signal sync.Once
}{groups: map[int]bool{}}

// endOnSignal ends all workers when this process is told to stop, because signals sent to it or
// its group do not reach them.
func endOnSignal() {
	stop := make(chan os.Signal, 1)
	for _, s := range []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP} {
		if !signal.Ignored(s) { // nohup
			signal.Notify(stop, s)
		}
	}
	go func() {
		s := <-stop
		live.Lock() // for good, so that no worker starts any more
		for g := range live.groups {
			syscall.Kill(-g, syscall.SIGKILL)
		}
		signal.Reset(s)
		syscall.Kill(os.Getpid(), s.(syscall.Signal))
	}()
}

// process is a worker that runs.
type process struct {
	cmd    *exec.Cmd
	in     io.WriteCloser
	lines  chan []byte // every finished line it prints
	ended  chan struct{}
	out    []byte // valid when it has ended
	stderr bytes.Buffer
	err    error
}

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

func (r *Runner) start(args ...string) (*process, error) {
	live.signal.Do(endOnSignal)
	p := &process{cmd: exec.Command(r.Bin, args...), lines: make(chan []byte), ended: make(chan struct{})}
	p.cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdout := &lineWriter{lines: p.lines}
	p.cmd.Stdout, p.cmd.Stderr = stdout, &p.stderr
	in, err := p.cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	p.in = in
	live.Lock()
	if err = p.cmd.Start(); err == nil {
		live.groups[p.cmd.Process.Pid] = true
	}
	live.Unlock()
	if err != nil {
		return nil, fmt.Errorf("run \"make setup\" in the Datum checkout, or set DATUM_GEOM to the datum-geom executable: %w", err)
	}
	go func() {
		p.err = p.cmd.Wait()
		live.Lock()
		delete(live.groups, p.cmd.Process.Pid)
		live.Unlock()
		p.out = stdout.out
		r.mu.Lock()
		r.Calls++
		if ru, ok := p.cmd.ProcessState.SysUsage().(*syscall.Rusage); ok {
			rss := int64(ru.Maxrss)
			if runtime.GOOS == "linux" {
				rss *= 1024
			}
			r.MaxRSS = max(r.MaxRSS, rss)
		}
		r.mu.Unlock()
		close(p.ended)
	}()
	return p, nil
}

// kill ends the worker with everything it started, and returns when it is gone.
func (p *process) kill() {
	syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL)
	for {
		select {
		case <-p.lines:
		case <-p.ended:
			return
		}
	}
}

func (p *process) gone() bool {
	select {
	case <-p.ended:
		return true
	default:
		return false
	}
}

// next returns the next line that the worker prints. When it ended or the time is up there is
// none, and it is gone.
func (p *process) next(timeout <-chan time.Time) ([]byte, error) {
	select {
	case line := <-p.lines:
		return line, nil
	case <-timeout:
		p.kill()
		return nil, ErrTime
	case <-p.ended:
		if p.err == nil {
			return nil, io.EOF
		}
		return nil, p.err
	}
}

// run gives the worker its input and returns what it printed.
func (r *Runner) run(stdin []byte, args ...string) ([]byte, error) {
	p, err := r.start(args...)
	if err != nil {
		return nil, err
	}
	go func() {
		p.in.Write(stdin) // a worker that ends early says why itself
		p.in.Close()
	}()
	timer := time.NewTimer(r.left())
	defer timer.Stop()
	for {
		if _, err := p.next(timer.C); err == io.EOF {
			return p.out, nil
		} else if err != nil {
			return append(p.out, p.stderr.Bytes()...), err
		}
	}
}
