package diff

import (
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
	"sort"
	"strings"
	"testing"

	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
	"github.com/Leo-Zh9/datum/services/api/internal/graph"
	"github.com/Leo-Zh9/datum/services/api/internal/match"
)

type allDifferent struct{}

func (allDifferent) Compare(pairs []GeomPair) (map[GeomPair]GeomResult, error) {
	out := map[GeomPair]GeomResult{}
	for _, p := range pairs {
		out[p] = GeomResult{State: "different"}
	}
	return out, nil
}

// changesFor compares two revisions of an assembly in which one part changed shape
// and another turned by 90 degrees. v is both the size of the first and the position
// of the second. It returns the before and after values as they appear in the JSON.
func changesFor(t *testing.T, before, after [3]float64) (size, position [2]string) {
	t.Helper()
	revision := func(geometry string, area float64, v [3]float64, turned bool) *graph.Assembly {
		m := graph.Identity
		if turned {
			m[0], m[1], m[4], m[5] = 0, -1, 1, 0
		}
		m[3], m[7], m[11] = v[0], v[1], v[2]
		a, err := graph.New(&extraction.Extraction{Roots: []string{"root"}, Definitions: []extraction.Definition{
			{Key: "root", Name: "assembly", Kind: "assembly"},
			{Key: "flange", Name: "flange", Kind: "part", Geometry: geometry, Props: &extraction.Props{Area: area, Dims: v}},
			{Key: "bracket", Name: "bracket", Kind: "part", Geometry: "bracket-geometry", Props: &extraction.Props{}},
		}, Instances: []extraction.Instance{
			{Key: "e1", Parent: "root", Child: "flange", Name: "flange", Transform: graph.Identity},
			{Key: "e2", Parent: "root", Child: "bracket", Name: "bracket", Transform: m},
		}})
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	b, h := revision("flange-geometry-1", 100, before, false), revision("flange-geometry-2", 101, after, true)
	r, err := Compute(b, h, match.Match(b, h, match.Combined), allDifferent{})
	if err != nil {
		t.Fatal(err)
	}
	text := func(v any) string {
		out, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}
	for _, c := range r.Changes {
		switch c.Category {
		case GeometryModified:
			old, next := c.Before.(map[string]any), c.After.(map[string]any)
			if old["area_mm2"] == next["area_mm2"] {
				t.Fatal("the area change is missing")
			}
			size = [2]string{text(old["dims_mm"]), text(next["dims_mm"])}
		case PositionModified:
			position = [2]string{text(c.Before), text(c.After)}
		}
	}
	return size, position
}

func TestMeasurementNoiseIsNotReported(t *testing.T) {
	for _, c := range []struct {
		name          string
		before, after [3]float64
		want          [2]string
	}{
		{"noise", [3]float64{40.00000004, 70, 120}, [3]float64{40.0000001, 70, 120.0000002}, [2]string{"[40,70,120]", "[40,70,120]"}},
		{"noise across a rounding boundary", [3]float64{1.00004, 2.0000004, 3}, [3]float64{1.00009, 2.0000006, 3}, [2]string{"[1.00004,2,3]", "[1.00004,2,3]"}},
		{"noise around zero", [3]float64{-1e-9, 0, 1e-9}, [3]float64{1e-9, -1e-9, 0}, [2]string{"[0,0,0]", "[0,0,0]"}},
		{"noise far from the origin", [3]float64{1e6, -1e6, 1e6}, [3]float64{1e6 + 5e-5, -1e6 - 5e-5, 1e6}, [2]string{"[1000000,-1000000,1000000]", "[1000000,-1000000,1000000]"}},
		{"real change beside noise", [3]float64{40, 70, 120}, [3]float64{40.0000001, 70, 120.001}, [2]string{"[40,70,120]", "[40,70,120.001]"}},
		{"fractions of an inch", [3]float64{0.396875, 0.79375, 25.4}, [3]float64{0.79375, 0.79375, 25.4}, [2]string{"[0.396875,0.79375,25.4]", "[0.79375,0.79375,25.4]"}},
	} {
		size, position := changesFor(t, c.before, c.after)
		if size != c.want {
			t.Errorf("%s: size %v, want %v", c.name, size, c.want)
		}
		if position != c.want {
			t.Errorf("%s: position %v, want %v", c.name, position, c.want)
		}
	}
}

// placement is one line of a test assembly. A placement with parts below it has a
// name that other placements use as their parent. "x#2" places the definition x again.
// "x!" is the part x with a new shape.
type placement struct {
	parent, name string
	at           graph.Mat
}

func at(x, y, z float64) graph.Mat {
	m := graph.Identity
	m[3], m[7], m[11] = x, y, z
	return m
}

func turned(angle float64) graph.Mat {
	m := graph.Identity
	m[0], m[1], m[4], m[5] = math.Cos(angle), -math.Sin(angle), math.Sin(angle), math.Cos(angle)
	return m
}

// moves lists the reported moves as "name distance mm angle°".
func moves(t *testing.T, base, head []placement) (*Report, []string) {
	t.Helper()
	revision := func(ps []placement) *graph.Assembly {
		e := &extraction.Extraction{Roots: []string{"root"}, Definitions: []extraction.Definition{{Key: "root", Name: "root", Kind: "assembly"}}}
		parents := map[string]bool{}
		for _, p := range ps {
			parents[p.parent] = true
		}
		for _, p := range ps {
			edited := strings.HasSuffix(p.name, "!")
			p.name = strings.TrimSuffix(p.name, "!")
			name, _, again := strings.Cut(p.name, "#")
			e.Instances = append(e.Instances, extraction.Instance{Key: "e:" + p.name, Parent: p.parent, Child: name, Name: p.name, Transform: p.at})
			if again {
				continue
			}
			d := extraction.Definition{Key: name, Name: name, Kind: "assembly"}
			if !parents[name] {
				d.Kind, d.Geometry = "part", "geometry of "+name
				d.Props = &extraction.Props{PrincipalMoments: [3]float64{1, 2, 3}, Dims: [3]float64{10, 10, 10}}
				if edited {
					d.Geometry = "new geometry of " + name
				}
				if strings.HasPrefix(p.name, "pin") { // round about its own Z axis
					d.Props.PrincipalMoments = [3]float64{2, 2, 1}
					d.Props.PrincipalAxes = [][3]float64{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}
				}
			}
			e.Definitions = append(e.Definitions, d)
		}
		a, err := graph.New(e)
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	b, h := revision(base), revision(head)
	r, err := Compute(b, h, match.Match(b, h, match.Combined), allDifferent{})
	if err != nil {
		t.Fatal(err)
	}
	out := []string{}
	for _, c := range r.Changes {
		if c.Category == GeometryModified {
			continue
		}
		ev, ok := c.Evidence.(map[string]any)
		if c.Category != PositionModified || !ok {
			t.Fatalf("unexpected change %+v", c)
		}
		text := fmt.Sprintf("%s %.3f mm %.3f°", strings.TrimPrefix(c.Head, "e:"), ev["world_translation_mm"], ev["world_rotation_deg"])
		if ev["stayed_in_place"] == true {
			text += " stayed"
		}
		out = append(out, text)
	}
	sort.Strings(out)
	return r, out
}

func TestPartsLeftBehind(t *testing.T) {
	// Eight parts under the root and a sub-assembly with a nested one below it.
	model := func() []placement {
		ps := []placement{}
		for i := range 8 {
			ps = append(ps, placement{"root", string(rune('a' + i)), at(float64(i)*50, 0, 0)})
		}
		return append(ps, placement{"root", "gripper", at(0, 300, 0)}, placement{"gripper", "jaw", at(10, 0, 0)},
			placement{"gripper", "wrist", at(0, 20, 0)}, placement{"wrist", "motor", at(0, 0, 5)}, placement{"wrist", "pin", at(0, 0, 0)})
	}
	// move applies m, in the parent's frame, to the named placements.
	move := func(ps []placement, m graph.Mat, names ...string) []placement {
		for i, p := range ps {
			if slices.Contains(names, p.name) {
				ps[i].at = m.Mul(p.at)
			}
		}
		return ps
	}
	edit := func(ps []placement, names ...string) []placement {
		for i, p := range ps {
			if slices.Contains(names, p.name) {
				ps[i].name += "!"
			}
		}
		return ps
	}
	bolted := func(x float64) []placement {
		return []placement{{"root", "cover", at(0, 0, 0)}, {"root", "seal", at(0, 0, -2)}, {"root", "screw", at(x, 0, 0)},
			{"root", "screw#2", at(x+40, 0, 0)}, {"root", "screw#3", at(x, 40, 0)}, {"root", "screw#4", at(x+40, 40, 0)}}
	}
	twice := func(ps []placement) []placement { return append(ps, placement{"root", "gripper#2", at(0, 600, 0)}) }
	all := []string{"a", "b", "c", "d", "e", "f", "g", "h", "gripper"}
	shift := at(100, 0, 0)
	inverse := shift.RigidInverse()
	// Turned about the pin, which stands at (0, 320, 0).
	aboutPin := at(0, 320, 0).Mul(turned(math.Pi / 2)).Mul(at(0, -320, 0))
	noise := at(0, 300, 0).Mul(turned(8e-7)).Mul(at(0, -300, 0))
	for _, c := range []struct {
		name string
		base []placement
		head []placement
		want []string
	}{
		{"nothing moved", model(), model(), nil},
		{"the whole model moved", model(), move(model(), shift, all...), nil},
		{"the whole model turned", model(), move(model(), turned(1), all...), nil},
		{"two parts left behind", model(), move(model(), shift, all[2:]...), []string{"a 100.000 mm 0.000° stayed", "b 100.000 mm 0.000° stayed"}},
		{"a sub-assembly left behind", model(), move(model(), shift, all[:8]...), []string{"gripper 100.000 mm 0.000° stayed"}},
		{"one of two equal sub-assemblies left behind", twice(model()), move(twice(model()), shift, all...), []string{"gripper#2 100.000 mm 0.000° stayed"}},
		{"a nested sub-assembly held in place", model(), move(move(model(), shift, all...), inverse, "wrist"), []string{"wrist 100.000 mm 0.000° stayed"}},
		{"one child held in place", model(), move(move(model(), shift, all...), inverse, "jaw"), []string{"jaw 100.000 mm 0.000° stayed"}},
		{"one child went with the model", model(), move(model(), shift, append([]string{"jaw"}, all[:8]...)...), []string{"wrist 100.000 mm 0.000° stayed"}},
		{"a part moved inside a sub-assembly left behind", model(), move(move(model(), shift, all[:8]...), at(0, 5, 0), "jaw"),
			[]string{"gripper 100.000 mm 0.000° stayed", "jaw 100.125 mm 0.000°"}},
		{"a sub-assembly left behind by a turn about its round pin", model(), move(model(), aboutPin, all[:8]...), []string{"gripper 31.623 mm 90.000° stayed"}},
		{"a nested sub-assembly that went further", model(), move(move(model(), shift, all...), at(5, 0, 0), "wrist"), []string{"wrist 5.000 mm 0.000°"}},
		{"a sub-assembly that only went ahead", model(), move(model(), at(105, 0, 0), "gripper"), []string{"gripper 105.000 mm 0.000°"}},
		{"an edited part that stayed", model(), edit(move(model(), shift, all[1:]...), "a"), []string{"a 100.000 mm 0.000° stayed"}},
		{"an edited part that moved along", model(), edit(move(model(), shift, all...), "a"), nil},
		{"screws that moved with holes in the edited parts", bolted(0), edit(bolted(8), "cover", "seal"),
			[]string{"screw 8.000 mm 0.000°", "screw#2 8.000 mm 0.000°", "screw#3 8.000 mm 0.000°", "screw#4 8.000 mm 0.000°"}},
		{"screws that moved on their own", bolted(0), bolted(8),
			[]string{"screw 8.000 mm 0.000°", "screw#2 8.000 mm 0.000°", "screw#3 8.000 mm 0.000°", "screw#4 8.000 mm 0.000°"}},
		{"a small majority moved", model(), move(model(), shift, all[:6]...),
			[]string{"a 100.000 mm 0.000°", "b 100.000 mm 0.000°", "c 100.000 mm 0.000°", "d 100.000 mm 0.000°", "e 100.000 mm 0.000°", "f 100.000 mm 0.000°"}},
		{"noise that grows with distance", move(model(), at(3000, 0, 0), "jaw"), move(move(model(), at(3000, 0, 0), "jaw"), noise, "gripper"), nil},
	} {
		_, got := moves(t, c.base, c.head)
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}

	r, _ := moves(t, model(), move(model(), shift, all[2:]...))
	if r.Registration == nil || r.Registration.TranslationMM != [3]float64{100, 0, 0} {
		t.Errorf("the report must say what the moves are measured against: %+v", r.Registration)
	}
	if len(r.Changes) == 0 {
		t.Fatal("no changes")
	}
	if c := r.Changes[0]; c.Before != c.After || c.Before != [3]float64{0, 0, 0} {
		t.Errorf("a part that kept its placement: before %v, after %v", c.Before, c.After)
	}
}

func TestShiftCountsEveryPartThatMovedWithTheModel(t *testing.T) {
	spin := turned(0.7)
	for _, c := range []struct {
		name     string
		shift    graph.Mat
		spun     int       // the first pins, which also turn about their own axis
		first    graph.Mat // what the first part did on top
		agreeing int
		want     []string
	}{
		{"a plain shift", at(100, 0, 0), 0, graph.Identity, 14, nil},
		{"pins that also spun", at(100, 0, 0), 4, graph.Identity, 14, nil},
		{"half a hundredth", at(100.005, 0, 0), 0, graph.Identity, 14, nil},
		{"an eighth of an inch", at(3.175, 3.175, -3.175), 0, graph.Identity, 14, nil},
		{"an eighth of an inch and a turn", at(3.175, 0, 0).Mul(turned(33 * math.Pi / 180)), 0, graph.Identity, 14, nil},
		{"one part a little off", at(100, 0, 0), 0, at(0.004, 0, 0), 13, []string{"part 0 0.004 mm 0.000°"}},
		{"rounding noise in the first part", at(100, 0, 0), 0, turned(1e-7), 14, nil},
	} {
		var base, head []placement
		for i := range 14 {
			name := fmt.Sprintf("part %d", i)
			if i >= 10 {
				name = fmt.Sprintf("pin %d", i)
			}
			own := at(float64(i)*17.3, float64(i%5)*31.7, float64(i%3)*11.1)
			moved := c.shift.Mul(own)
			if i == 0 {
				moved = moved.Mul(c.first)
			}
			if i-10 >= 0 && i-10 < c.spun {
				moved = moved.Mul(spin)
			}
			base = append(base, placement{"root", name, own})
			head = append(head, placement{"root", name, moved})
		}
		r, got := moves(t, base, head)
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: got moves %q, want %q", c.name, got, c.want)
		}
		if g := r.Registration; g == nil {
			t.Errorf("%s: the shift is missing", c.name)
		} else if g.RotationDeg != 0 && g.RotationDeg < 1 {
			t.Errorf("%s: noise is reported as a turn of %g°", c.name, g.RotationDeg)
		} else if g.Agreeing != c.agreeing || g.Of != 14 || r.SymmetricSpins != c.spun {
			t.Errorf("%s: %d of %d moved with the model and %d spun, want %d of 14 and %d", c.name, g.Agreeing, g.Of, r.SymmetricSpins, c.agreeing, c.spun)
		}
	}
}

// A model that was turned and then written with rounded positions still moved as a whole.
// What rounding leaves over is listed as the small moves that it is.
func TestShiftInARoundedExport(t *testing.T) {
	round := func(m graph.Mat, step float64) graph.Mat {
		for _, i := range []int{3, 7, 11} {
			m[i] = math.Round(m[i]/step) * step
		}
		return m
	}
	whole := at(12.5, 40, 0).Mul(turned(33 * math.Pi / 180))
	for _, step := range []float64{0.001, 0.00254, 0.01} {
		for seed := range uint64(60) {
			random := rand.New(rand.NewPCG(seed, 0))
			parts := []int{3, 4, 40}[seed%3]
			var base, head []placement
			for i := range parts {
				name := fmt.Sprintf("part %d", i)
				own := at(random.Float64()*400, random.Float64()*300, random.Float64()*200)
				base = append(base, placement{"root", name, round(own, step)})
				if i == 7 {
					own = own.Mul(at(0, 0, 0.2))
				}
				head = append(head, placement{"root", name, round(whole.Mul(own), step)})
			}
			r, got := moves(t, base, head)
			if r.Registration == nil {
				t.Errorf("step %g, seed %d, %d parts: no shift, moves %q", step, seed, parts, got)
				continue
			}
			for _, c := range r.Changes {
				far := c.Evidence.(map[string]any)["world_translation_mm"].(float64)
				if nudged := strings.HasSuffix(c.Name, "part 7"); far > 4*step && !nudged || nudged && math.Abs(far-0.2) > 4*step {
					t.Errorf("step %g, seed %d: %s moved %g", step, seed, c.Name, far)
				}
			}
			if parts == 40 && !slices.ContainsFunc(got, func(m string) bool { return strings.HasPrefix(m, "part 7 0.") }) {
				t.Errorf("step %g, seed %d: the nudged part is missing from %q", step, seed, got)
			}
		}
	}
}

// Small moves that many parts make on purpose are not rounding.
func TestNudgedParts(t *testing.T) {
	model := func(by float64, nudge ...float64) (out []placement) {
		for i := range 10 {
			out = append(out, placement{"root", fmt.Sprintf("part %d", i), at(float64(i)*20+by+nudge[i%len(nudge)], 0, 0)})
		}
		return out
	}
	for _, c := range []struct {
		name  string
		by    float64
		nudge []float64
		shift bool
		moves int
	}{
		{"half of them by 0.03 mm", 0, []float64{0.03, 0}, false, 5},
		{"half of them by 0.04 mm in a model that moved", 100, []float64{0.04, 0}, true, 5},
		{"in both directions in a model that moved", 100, []float64{0, 0.04, -0.04, 0, 0}, true, 4},
	} {
		r, got := moves(t, model(0, 0), model(c.by, c.nudge...))
		if (r.Registration != nil) != c.shift || len(got) != c.moves {
			t.Errorf("%s: shift %+v, moves %q", c.name, r.Registration, got)
		}
	}
}
