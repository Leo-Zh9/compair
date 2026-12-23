package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/stl"
)

func TestFitOne(t *testing.T) {
	solid := func(text string) (*stl.Solid, string) {
		t.Helper()
		file := filepath.Join(t.TempDir(), "a.stl")
		if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
		s, err := stl.Read(file)
		if err != nil {
			t.Fatal(err)
		}
		return s, file
	}
	plain, print := solid(box(200, 150, 1))
	wider, _ := solid(box(201, 150, 1))
	huge, hugePrint := solid(box(3000, 2000, 5))
	// A part of nearly the same size with so many triangles that it takes longer than the time.
	m := wider.Mesh
	for range 8 {
		var finer stl.Mesh
		for _, x := range m {
			mid := func(a, b [3]float64) (p [3]float64) {
				for i := range p {
					p[i] = (a[i] + b[i]) / 2
				}
				return p
			}
			a, b, c := mid(x[0], x[1]), mid(x[1], x[2]), mid(x[2], x[0])
			for _, y := range [][3][3]float64{{x[0], a, c}, {a, x[1], b}, {c, b, x[2]}, {a, b, c}} {
				finer = append(finer, y)
			}
		}
		m = finer
	}
	parts := map[string]*stl.Solid{"plain": plain, "slow": stl.New(m)}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	fits, err := fitOne(ctx, print, parts)
	if err != nil || fits["plain"].kind != matches || fits["slow"].kind != unknown {
		t.Errorf("the closest part is not compared first, or lost when the time is over: %+v, %v", fits, err)
	}
	if fits["slow"].better(fit{}) {
		t.Error("a part that was not compared counts as close")
	}
	delete(parts, "plain")
	ctx, cancel = context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if fits, err := fitOne(ctx, print, parts); err != errSlow {
		t.Errorf("no part matches and the time is over: %+v, %v", fits, err)
	}
	// A hole in so large a sheet can be missed, so it does not count as a match.
	fits, err = fitOne(context.Background(), hugePrint, map[string]*stl.Solid{"huge": huge})
	if f := fits["huge"]; err != nil || f.kind != unproven || f.how() != "the same as far as checked. A hole of up to 6 mm could be missed" {
		t.Errorf("%+v: %s, %v", f, f.how(), err)
	}
}
