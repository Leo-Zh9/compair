package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"math"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
	"github.com/Leo-Zh9/datum/services/api/internal/geomexec"
	"github.com/Leo-Zh9/datum/services/api/internal/report"
	"github.com/Leo-Zh9/datum/services/api/internal/stl"
)

const (
	// printTol is how far an STL may be from a part that it matches, in mm. Both are made of flat
	// triangles: those of the part are up to 0.1 mm from its round faces.
	printTol = 0.15
	// printTime is how long one STL may take.
	printTime = time.Minute
	// An STL is as large as a part, so that a comment on it is worth reading, up to these differences.
	stlVolumeTol = 0.02
	stlAreaTol   = 0.03
)

// fit is what laying an STL over a part showed. The better one is larger.
type fit struct {
	kind int
	off  float64 // mm, the largest distance
	gap  bool    // the part has a face that the CAD kernel could not read, and the STL has a surface there
	hole float64 // mm, how wide a hole can be missed in a large part, or 0
}

const (
	unknown  = iota - 1 // the time ran out
	another             // shape
	mirrored            // it fits when it is mirrored
	nearly              // it fits but for a small part of the surface
	unproven            // what is left can be a small change or a coarse export
	matches
)

func (f fit) better(than fit) bool {
	return f.kind > than.kind || f.kind == than.kind && f.off < than.off
}

// how completes "the part is ...".
func (f fit) how() string {
	switch f.kind {
	case another:
		return "of another size or shape"
	case unknown:
		return "not compared, because the time ran out"
	case mirrored:
		return "its mirror image"
	}
	if f.off <= printTol && f.gap {
		return "the same except at a face that could not be read"
	}
	if f.off <= printTol {
		return fmt.Sprintf("the same as far as checked. A hole of up to %.0f mm could be missed", math.Ceil(f.hole))
	}
	return fmt.Sprintf("up to %.2f mm off", f.off)
}

type stlFile struct {
	Path, blob string
	file       string         // a copy outside the repository
	fits       map[string]fit // by the geometry of the part, when it is not another shape
	err        error          // why it was not checked
}

var (
	errGaps   = errors.New("the surface has gaps")
	errSlow   = errors.New("it took too long")
	errSilent = errors.New("Git LFS sent nothing for a minute")
)

// patience is how long Git LFS may send nothing at all before the files that are left are given up.
var patience = time.Minute

// loadSTL copies the files out of Git, several at a time because Git LFS may have to load each one. The
// copies stay in the cache for a later check.
func loadSTL(ctx context.Context, rev string, found []*stlFile) error {
	cache := filepath.Join(geomexec.New().CacheDir, "stl-2")
	if err := os.MkdirAll(cache, 0o755); err != nil {
		return err
	}
	// What loads the files has process groups of its own, which a signal to this process does not reach.
	signalled, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()
	loading, giveUp := context.WithCancelCause(signalled)
	defer giveUp(nil)
	// Git LFS notes there how much of a file it has, so a large file on a slow line is not taken for a dead one.
	progress, err := os.CreateTemp(cache, "progress-")
	if err != nil {
		return err
	}
	progress.Close()
	defer os.Remove(progress.Name())
	if err := os.Setenv("GIT_LFS_PROGRESS", progress.Name()); err != nil {
		return err
	}
	defer os.Unsetenv("GIT_LFS_PROGRESS")
	var finished atomic.Int64 // when the last file was there
	finished.Store(time.Now().UnixNano())
	go func() {
		for tick := time.NewTicker(patience / 20); ; {
			select {
			case <-loading.Done():
				tick.Stop()
				return
			case <-tick.C:
			}
			last := time.Unix(0, finished.Load())
			if info, err := os.Stat(progress.Name()); err == nil && info.ModTime().After(last) {
				last = info.ModTime()
			}
			if time.Since(last) > patience {
				giveUp(errSilent)
			}
		}
	}()
	var wait sync.WaitGroup
	slots := make(chan struct{}, 8)
	for _, f := range found {
		wait.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			f.file = filepath.Join(cache, f.blob+".stl")
			if _, err := os.Stat(f.file); err == nil {
				return
			}
			tmp, err := os.MkdirTemp(cache, "new-")
			if err != nil {
				f.err = err
				return
			}
			defer os.RemoveAll(tmp)
			whole := filepath.Join(tmp, "a.stl")
			f.err = gitShow(loading, rev, f.Path, whole)
			switch {
			case f.err == nil:
				finished.Store(time.Now().UnixNano())
				f.err = os.Rename(whole, f.file)
			case ctx.Err() != nil:
				f.err = errSlow
			case loading.Err() != nil:
				f.err = context.Cause(loading)
			}
		})
	}
	wait.Wait()
	if ctx.Err() != nil {
		return nil // the time ran out, and each file says so
	}
	return signalled.Err()
}

// part is a part of a STEP file: the file with its triangles, and the exact measures.
type part struct {
	file  string
	props *extraction.Props
}

// fitSTL lays every file over the parts of about its size, small files first. parts is by geometry. A file
// that is not finished when the time is over counts as not checked.
func fitSTL(ctx context.Context, found []*stlFile, parts map[string]part) error {
	solids := map[string]*stl.Solid{}
	for geometry, p := range parts {
		s, err := stl.ReadGLB(p.file)
		if err != nil {
			return err
		}
		if s == nil {
			continue
		}
		// The CAD kernel leaves out faces that it cannot turn into triangles. It can still measure them.
		if m := p.props; !s.Closed && len(m.PrincipalAxes) == 3 {
			s.Volume, s.Area, s.Centroid, s.Moments, s.Axes = m.Volume, m.Area, m.Centroid, m.PrincipalMoments, [3][3]float64(m.PrincipalAxes)
		}
		solids[geometry] = s
	}
	type result struct {
		f    *stlFile
		fits map[string]fit
		err  error
	}
	results := make(chan result, len(found))
	slots := make(chan struct{}, runtime.GOMAXPROCS(0))
	var queue []*stlFile
	size := map[*stlFile]int64{}
	for _, f := range found {
		if f.err != nil {
			continue
		}
		f.err = errSlow // until the result is there
		queue = append(queue, f)
		if info, err := os.Stat(f.file); err == nil { // fitOne reports what is wrong with the file
			size[f] = info.Size()
		}
	}
	slices.SortStableFunc(queue, func(a, b *stlFile) int { return cmp.Compare(size[a], size[b]) })
	waiting := len(queue)
	go func() {
		for _, f := range queue {
			slots <- struct{}{}
			go func() {
				defer func() { <-slots }()
				fits, err := fitOne(ctx, f.file, solids)
				results <- result{f, fits, err}
			}()
		}
	}()
	for ; waiting > 0; waiting-- {
		select {
		case r := <-results:
			r.f.fits, r.f.err = r.fits, r.err
		case <-ctx.Done():
			return nil
		}
	}
	return nil
}

func fitOne(ctx context.Context, file string, parts map[string]*stl.Solid) (map[string]fit, error) {
	ctx, cancel := context.WithTimeout(ctx, printTime)
	defer cancel()
	if ctx.Err() != nil {
		return nil, errSlow
	}
	s, err := stl.Read(file)
	if err != nil {
		return nil, err
	}
	if !s.Closed {
		return nil, errGaps
	}
	var other *stl.Solid
	fits := map[string]fit{}
	// The part whose measures are closest comes first, so that a right print is found at once among many
	// parts that are nearly alike.
	order := slices.Collect(maps.Keys(parts))
	order = slices.DeleteFunc(order, func(g string) bool { return !s.Like(parts[g]) })
	slices.SortFunc(order, func(a, b string) int {
		return cmp.Or(cmp.Compare(s.Unlike(parts[a]), s.Unlike(parts[b])), cmp.Compare(a, b))
	})
	found := false
	for _, geometry := range order {
		p := parts[geometry]
		l, err := stl.Lay(ctx, s, p, printTol)
		size := func(volume, area float64) bool {
			return rel(s.Volume, p.Volume) <= volume && rel(s.Area, p.Area) <= area
		}
		f := fit{another, l.Max, l.Gap, l.Hidden}
		switch {
		case err != nil:
		case l.Max <= printTol && !l.Gap && l.Hidden == 0:
			f.kind = matches
			found = true
		case l.Excess <= printTol || l.Max <= 2*printTol:
			f.kind = unproven
		case size(stlVolumeTol, stlAreaTol):
			if l.Share >= 0.95 {
				f.kind = nearly
			}
			if size(0.01, 0.01) {
				if other == nil {
					other = s.Mirrored()
				}
				var m stl.Fit
				if m, err = stl.Lay(ctx, other, p, printTol); err == nil && m.Max <= printTol && !m.Gap {
					f.kind = mirrored
				}
			}
		}
		if err != nil && !found {
			return nil, errSlow
		}
		if err != nil {
			f.kind = unknown // the print is found, and only that counts
		}
		if f.kind != another {
			fits[geometry] = f
		}
	}
	return fits, nil
}

// notChecked says which files were not checked and why.
func notChecked(found []*stlFile) (text string) {
	for _, r := range []struct {
		why  string
		mine func(error) bool
	}{
		{"could not be read.** They are damaged, or Git LFS could not load them", func(err error) bool { return err != errGaps && err != errSlow && err != errSilent }},
		{"were not checked, because their surface has gaps.** A slicer or CAD program can repair them", func(err error) bool { return err == errGaps }},
		{"were not checked, because Git LFS sent nothing for a minute.** They may or may not match", func(err error) bool { return err == errSilent }},
		{"were not checked, because the time ran out.** They may or may not match", func(err error) bool { return err == errSlow }},
	} {
		var names []string
		for _, f := range found {
			if f.err != nil && r.mine(f.err) {
				if len(names) == 0 { // the others mostly fail for the same reason
					fmt.Fprintf(os.Stderr, "datum: %s: %v\n", f.Path, f.err)
				}
				names = append(names, report.Code(f.Path))
			}
		}
		if n := len(names); n > 0 {
			more := ""
			if n > 10 {
				more = fmt.Sprintf(" and %d more", n-10)
			}
			text += fmt.Sprintf("**%d of %d STL files %s: %s%s.\n\n", n, len(found), r.why, strings.Join(names[:min(n, 10)], ", "), more)
		}
	}
	return text
}
