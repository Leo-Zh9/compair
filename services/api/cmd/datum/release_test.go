package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
	"github.com/Leo-Zh9/datum/services/api/internal/stl"
)

func TestPrints(t *testing.T) {
	if args := os.Getenv("TEST_DATUM_ARGS"); args != "" { // the command under test
		os.Args = append([]string{"datum"}, strings.Split(args, " ")...)
		main()
		return
	}
	root := t.TempDir()
	write := func(name, text string, mode os.FileMode) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(filepath.Join(root, name)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, name), []byte(text), mode); err != nil {
			t.Fatal(err)
		}
	}
	foot, tall, low := [6]float32{0, 0, 0, 60, 40, 5}, [6]float32{0, 0, 5, 9, 14, 30}, [6]float32{40, 25, 5, 60, 40, 11}
	left := boxes(foot, tall, low)
	right := boxes([6]float32{-60, 0, 0, 0, 40, 5}, [6]float32{-9, 0, 5, 0, 14, 30}, [6]float32{-60, 25, 5, -40, 40, 11})
	mark := boxes(foot, tall, low, [6]float32{25, 5, 5, 30, 6, 6})
	scratch := boxes(foot, tall, low, [6]float32{25, 5, 5, 30, 6, 5.2})
	pair := boxes([6]float32{0, 0, 0, 7, 8, 9}, [6]float32{20, 0, 0, 27, 8, 9}) // one part of two bodies
	// A STEP file holds its own name. What the geometry worker makes of it is prepared.
	for step, parts := range map[string]map[string]string{"arm": {"left arm": left, "cube": box(10, 10, 10)}, "feet": {"cube": box(10, 10, 10), "pair": pair, "screw": box(2, 2, 9)}} {
		e := extraction.Extraction{Format: "datum.extraction/1", Roots: []string{"all"}, Definitions: []extraction.Definition{{Key: "all", Name: "all", Kind: "assembly"}}}
		for name, shape := range parts {
			write("shape.stl", shape, 0o644)
			m, err := stl.Read(filepath.Join(root, "shape.stl"))
			if err != nil {
				t.Fatal(err)
			}
			e.Instances = append(e.Instances, extraction.Instance{Key: name, Parent: "all", Child: name, Name: name, Transform: [16]float64{0: 1, 5: 1, 10: 1, 15: 1}})
			e.Definitions = append(e.Definitions, extraction.Definition{Key: name, Name: name, Kind: "part", Geometry: name, Props: &extraction.Props{Volume: m.Volume}})
			write("made/"+step+"/mesh/"+name+".glb", glb(shape), 0o644)
		}
		b, err := json.Marshal(e)
		if err != nil {
			t.Fatal(err)
		}
		write("made/"+step+"/extraction.json", string(b), 0o644)
		write(step+".step", step, 0o644)
	}
	write("datum-geom", "#!/bin/sh\nif [ $1 = version ]; then echo '{}'; else cp -R '"+root+"/made/'\"$(cat \"$2\")\"/. \"$3\"; fi\n", 0o755)
	for name, text := range map[string]string{
		"arm.stl": left, "sub/![x](y).STL": box(10, 10, 10), "mirrored.stl": right, "old.stl": mark, "coarse.stl": scratch, "other.stl": box(30, 40, 50),
		"all.stl":  boxes([6]float32{0, 0, 0, 10, 10, 10}, [6]float32{20, 0, 0, 30, 10, 10}, [6]float32{40, 0, 0, 50, 10, 10}),
		"feet.stl": pair, "pointer.stl": gitLFSPointer + "oid sha256:0\nsize 3\n", "readme.txt": "no print",
	} {
		write("prints/"+name, text, 0o644)
	}
	write("empty/readme.txt", "no print", 0o644)
	run := func(args string) (string, int) {
		t.Helper()
		cmd := exec.Command(os.Args[0], "-test.run=^TestPrints$")
		cmd.Dir = root
		cmd.Env = append(os.Environ(), "TEST_DATUM_ARGS="+args, "DATUM_GEOM="+filepath.Join(root, "datum-geom"), "DATUM_CACHE="+t.TempDir())
		out, err := cmd.CombinedOutput()
		if cmd.ProcessState == nil {
			t.Fatal(err)
		}
		return string(out), cmd.ProcessState.ExitCode()
	}

	out, code := run("prints -format json arm.step feet.step prints")
	var r printReport
	if err := json.NewDecoder(strings.NewReader(out)).Decode(&r); err != nil || code != 0 {
		t.Fatalf("exit %d, %v\n%s", code, err, out)
	}
	got := map[string]printResult{}
	for _, p := range r.Prints {
		got[p.File] = p
	}
	none := []string{}
	for _, want := range []printResult{
		{"arm.stl", "matches", []string{"left arm"}, ""},
		{"sub/![x](y).STL", "matches", []string{"cube"}, ""},
		{"feet.stl", "matches", []string{"pair"}, ""},
		{"mirrored.stl", "no_match", []string{"left arm"}, "its mirror image"},
		{"old.stl", "no_match", []string{"left arm"}, "up to 1.00 mm off"},
		{"coarse.stl", "not_proven", []string{"left arm"}, "up to 0.20 mm off"},
		{"other.stl", "no_match", none, ""},
		{"all.stl", "not_checked", none, "it holds 3 separate bodies"},
		{"pointer.stl", "not_checked", none, "not an STL file"},
	} {
		if !reflect.DeepEqual(got[want.File], want) {
			t.Errorf("%+v, not %+v", got[want.File], want)
		}
	}
	if len(r.Prints) != 9 || !reflect.DeepEqual(r.Missing, []string{"screw"}) || !reflect.DeepEqual(r.Step, []string{"arm.step", "feet.step"}) {
		t.Errorf("%d prints, no print for %v, from %v", len(r.Prints), r.Missing, r.Step)
	}

	for _, c := range []struct {
		args string
		code int
		want []string
	}{
		{"prints arm.step feet.step prints", 0, []string{
			"**9 prints: 3 match a part, 3 match no part, 1 not proven, 2 not checked.**",
			"no point checked is more than 0.15 mm from the part",
			"| `mirrored.stl` | Matches no part | the closest, `left arm`, is its mirror image |",
			"| `old.stl` | Matches no part | the closest, `left arm`, is up to 1.00 mm off |",
			"| `other.stl` | Matches no part | none is close |",
			"| `coarse.stl` | Same size, not proven | `left arm` is up to 0.20 mm off, which can be a small change or a coarse export |",
			"| `all.stl` | Not checked | it holds 3 separate bodies |",
			"| `sub/![x](y).STL` | Matches | `cube` |",
			"\n- `screw`\n"}},
		{"prints -time-limit 1ms arm.step prints", 124, []string{"ran out of time"}},
		{"prints arm.step empty", 2, []string{"empty holds no STL file"}},
		{"prints arm.step nope", 2, []string{"nope"}},
		{"prints prints", 2, []string{"usage: datum prints"}},
	} {
		out, code := run(c.args)
		if code != c.code {
			t.Errorf("%s: exit %d\n%s", c.args, code, out)
		}
		for _, want := range c.want {
			if !strings.Contains(out, want) {
				t.Errorf("%s: no %q in\n%s", c.args, want, out)
			}
		}
	}
}
