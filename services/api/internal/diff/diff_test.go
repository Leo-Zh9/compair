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

	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
	"github.com/Leo-Zh9/compair/services/api/internal/graph"
	"github.com/Leo-Zh9/compair/services/api/internal/match"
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

// moves lists the reported moves as "name distance mm angle°". shape can change the
// part definitions of both revisions.
func moves(t *testing.T, base, head []placement, shape ...func(*extraction.Definition)) (*Report, []string) {
	t.Helper()
	return movesWith(t, allDifferent{}, base, head, shape...)
}

func assemblyOf(t *testing.T, ps []placement, shape ...func(*extraction.Definition)) *graph.Assembly {
	t.Helper()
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
			for _, change := range shape {
				change(&d)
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

func movesWith(t *testing.T, eq Equivalence, base, head []placement, shape ...func(*extraction.Definition)) (*Report, []string) {
	t.Helper()
	b, h := assemblyOf(t, base, shape...), assemblyOf(t, head, shape...)
	r, err := Compute(b, h, match.Match(b, h, match.Combined), eq)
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

// Each line is a record that a reader sees. The records it stands for are only in the report.
func TestAnAddedOrRemovedPartIsOneChange(t *testing.T) {
	in := func(parent string, names ...string) (out []placement) {
		for i, name := range names {
			out = append(out, placement{parent, name, at(float64(100*i+len(parent)), 0, 0)})
		}
		return out
	}
	frame := in("root", "plate", "beam", "screw")
	// Two legs with a foot each.
	legs := slices.Concat(in("root", "leg", "leg#2"), in("leg", "foot"))
	for _, c := range []struct {
		name       string
		base, head []placement
		want       []string
		records    int
	}{
		{"new part", frame, slices.Concat(frame, []placement{{"root", "chain", at(0, 50, 0)}}),
			[]string{"added definition chain 0 1"}, 3},
		{"new part in three places", frame, slices.Concat(frame, []placement{{"root", "chain", at(0, 50, 0)}, {"root", "chain#2", at(0, 60, 0)}, {"root", "chain#3", at(0, 70, 0)}}),
			[]string{"added definition chain 0 3"}, 5},
		{"part that is gone", slices.Concat(frame, []placement{{"root", "chain", at(0, 50, 0)}, {"root", "chain#2", at(0, 60, 0)}}), frame,
			[]string{"removed definition chain 2 0"}, 4},
		{"one more screw", frame, slices.Concat(frame, []placement{{"root", "screw#2", at(0, 50, 0)}}),
			[]string{"added instance root / screw#2 (screw) 1 2"}, 2},
		{"one screw less", slices.Concat(frame, []placement{{"root", "screw#2", at(0, 50, 0)}}), frame,
			[]string{"removed instance root / screw#2 (screw) 2 1"}, 2},
		{"two more screws", frame, slices.Concat(frame, []placement{{"root", "screw#2", at(0, 50, 0)}, {"root", "screw#3", at(0, 60, 0)}}),
			[]string{"added instance root / screw#2 (screw)", "added instance root / screw#3 (screw)", "quantity_changed definition screw"}, 3},
		{"one more foot in a leg that is there twice", legs, slices.Concat(legs, []placement{{"leg", "foot#2", at(0, 50, 0)}}),
			[]string{"added instance leg / foot#2 (foot) 2 4"}, 2},
		{"another leg, and one more foot in each", legs, slices.Concat(legs, []placement{{"root", "leg#3", at(0, 90, 0)}, {"leg", "foot#2", at(0, 50, 0)}}),
			[]string{"added instance leg / foot#2 (foot)", "added instance root / leg#3 (leg) 2 3", "quantity_changed definition foot"}, 4},
		{"a foot less, but one more leg with two", append(in("root", "leg", "foot#3"), in("leg", "foot", "foot#2")...),
			append(in("root", "leg", "leg#2"), in("leg", "foot", "foot#2")...),
			[]string{"added instance root / leg#2 (leg) 1 2", "quantity_changed definition foot", "removed instance root / foot#3 (foot)"}, 4},
		{"two more feet, but one leg less", legs, append(in("root", "leg", "foot#2", "foot#3"), in("leg", "foot")...),
			[]string{"added instance root / foot#2 (foot)", "added instance root / foot#3 (foot)", "quantity_changed definition foot", "removed instance root / leg#2 (leg) 2 1"}, 5},
		{"a foot more, but fewer feet", slices.Concat(legs, []placement{{"root", "leg#3", at(0, 90, 0)}, {"root", "leg#4", at(0, 120, 0)}, {"root", "leg#5", at(0, 150, 0)}, {"root", "leg#6", at(0, 180, 0)}}),
			slices.Concat(legs, []placement{{"root", "foot#2", at(0, 50, 0)}}),
			[]string{"added instance root / foot#2 (foot)", "quantity_changed definition foot", "quantity_changed definition leg",
				"removed instance root / leg#3 (leg)", "removed instance root / leg#4 (leg)", "removed instance root / leg#5 (leg)", "removed instance root / leg#6 (leg)"}, 7},
	} {
		b, h := assemblyOf(t, c.base), assemblyOf(t, c.head)
		r, err := Compute(b, h, match.Match(b, h, match.Combined), allDifferent{})
		if err != nil {
			t.Fatal(err)
		}
		if got := shown(r); !slices.Equal(got, c.want) || len(r.Changes) != c.records {
			t.Errorf("%s: %d records, shown %q", c.name, len(r.Changes), got)
		}
		total := 0
		for _, n := range r.Counts {
			total += n
		}
		if total != len(r.Changes) {
			t.Errorf("%s: the counts leave out records: %v", c.name, r.Counts)
		}
	}
}

func shown(r *Report) []string {
	out := []string{}
	for _, c := range r.Changes {
		if c.Repeats {
			continue
		}
		text := c.Category + " " + c.Level + " " + c.Name
		if c.Quantity != nil {
			text += fmt.Sprintf(" %d %d", c.Quantity[0], c.Quantity[1])
		}
		out = append(out, text)
	}
	sort.Strings(out)
	return out
}

func TestPartsWithOneNameStayApart(t *testing.T) {
	base := []placement{{"root", "plate", at(0, 0, 0)}}
	head := append(slices.Clone(base), placement{"root", "long", at(0, 50, 0)}, placement{"root", "short", at(0, 60, 0)}, placement{"root", "short#2", at(0, 70, 0)})
	same := func(d *extraction.Definition) {
		if d.Key != "plate" {
			d.Name = "screw"
		}
	}
	b, h := assemblyOf(t, base, same), assemblyOf(t, head, same)
	r, err := Compute(b, h, match.Match(b, h, match.Combined), allDifferent{})
	if err != nil {
		t.Fatal(err)
	}
	if got := shown(r); !slices.Equal(got, []string{"added definition screw 0 1", "added definition screw 0 2"}) {
		t.Errorf("%q", got)
	}
}

// A placement or part that the matcher is not sure about is never part of another row, and gets no quantity.
func TestInconclusiveRecordsStayApart(t *testing.T) {
	b := assemblyOf(t, []placement{{"root", "plate", at(0, 0, 0)}, {"root", "screw", at(0, 50, 0)}})
	changes := []Change{
		{Category: UnresolvedIdentity, Level: "definition", Base: "screw", Name: "screw"},
		{Category: UnresolvedIdentity, Level: "instance", Base: "e:screw", Name: "root / screw"},
		{Category: Removed, Level: "instance", Base: "e:screw", Name: "root / screw"},
		{Category: QuantityChanged, Level: "definition", Base: "screw", Name: "screw", Before: 1, After: 0},
	}
	joinRecords(changes, b, assemblyOf(t, []placement{{"root", "plate", at(0, 0, 0)}}))
	for _, c := range changes {
		if c.Repeats || c.Quantity != nil {
			t.Errorf("%+v", c)
		}
	}
}

// Equal parts have the same name, so only their places tell which is which.
func TestEqualPartsKeepTheirPlaces(t *testing.T) {
	degrees := func(a float64) graph.Mat { return turned(a * math.Pi / 180) }
	// The part "arm" lies 100 mm away from its origin.
	offset := func(d *extraction.Definition) {
		if d.Key == "arm" {
			d.Props.Centroid, d.Props.Volume, d.Props.Solids = [3]float64{100, 0, 0}, 1, 1
		}
	}
	row := func(name string, x ...float64) (out []placement) {
		for i, x := range x {
			n := name
			if i > 0 {
				n += fmt.Sprintf("#%d", i+1)
			}
			out = append(out, placement{"root", n, at(x, 0, 0)})
		}
		return out
	}
	// Four screws in a rail. The rail gets new axes, and nothing in the model moves for that.
	rail := func(last, axes graph.Mat, places ...graph.Mat) []placement {
		ps := row("screw", 0, 10, 20, 0)
		ps[3].at = last
		for i := range ps {
			ps[i].parent, ps[i].at = "rail", axes.RigidInverse().Mul(ps[i].at)
		}
		for i, m := range places {
			ps = append(ps, placement{"root", []string{"rail", "rail#2"}[i], m.Mul(axes)})
		}
		return ps
	}
	still, corner, end := graph.Identity, at(0, 40, 0), at(30, 0, 0)
	// Two equal parts, 20 mm apart, each turned about the centre of an arm.
	arms := func(name string, a, b float64, more ...placement) []placement {
		return append(more, placement{"root", name, degrees(a).Mul(at(-100, 0, 0))},
			placement{"root", name + "#2", at(0, 0, 20).Mul(degrees(b)).Mul(at(-100, 0, 0))})
	}
	inWheel := placement{"wheel", "arm", graph.Identity}
	for _, c := range []struct {
		name       string
		base, head []placement
		want       []string
	}{
		{"two bearings that turned on their shaft", // as in the Stealthburner extruder
			[]placement{{"root", "pin", at(0, 0, -28.6).Mul(degrees(21.8))}, {"root", "pin#2", at(0, 0, -54.2).Mul(degrees(60.9))}},
			[]placement{{"root", "pin", at(0, 0, -28.6).Mul(degrees(109.7))}, {"root", "pin#2", at(0, 0, -54.2).Mul(degrees(-34.4))}}, []string{}},
		{"two brackets that turned in place",
			[]placement{{"root", "bracket", degrees(0)}, {"root", "bracket#2", at(0, 0, 20).Mul(degrees(90))}},
			[]placement{{"root", "bracket", degrees(90)}, {"root", "bracket#2", at(0, 0, 20).Mul(degrees(0))}},
			[]string{"bracket 0.000 mm 90.000°", "bracket#2 0.000 mm 90.000°"}},
		{"two arms that turned about their centres, far from the origin",
			arms("arm", 0, 90), arms("arm", 90, 0), []string{"arm 0.000 mm 90.000°", "arm#2 0.000 mm 90.000°"}},
		{"two sub-assemblies that did the same",
			arms("wheel", 0, 90, inWheel), arms("wheel", 90, 0, inWheel), []string{"wheel 0.000 mm 90.000°", "wheel#2 0.000 mm 90.000°"}},
		{"one of three screws moved far", row("screw", 0, 10, 20), row("screw", 0, 10, 320), []string{"screw#3 300.000 mm 0.000°"}},
		{"a rail with another origin", rail(end, still, still), rail(end, at(10, 0, 0), still), []string{}},
		{"a rail with other axes", rail(corner, still, still), rail(corner, degrees(90), still), []string{}},
		{"a rail with other axes in two places of a model that moved",
			rail(corner, still, still, at(0, 90, 0).Mul(degrees(40))),
			rail(corner, at(5, 0, 0).Mul(degrees(90)), at(7, 8, 9), at(7, 98, 9).Mul(degrees(40))), []string{}},
		{"a rail that moved by the distance of its screws, with one screw moved far and rounded numbers",
			rail(end, still, still), rail(at(500, 0, 0), at(0.0004, 0, 0), at(10, 0, 0)), []string{"screw#4 470.000 mm 0.000°"}},
		{"two bars that cross in one point, saved in another order",
			[]placement{{"root", "bar", degrees(0)}, {"root", "bar#2", degrees(90)}},
			[]placement{{"root", "bar#2", degrees(90)}, {"root", "bar", degrees(0)}}, []string{}},
		{"two screws with names of their own that changed places",
			[]placement{{"root", "screw", at(0, 0, 0)}, {"root", "screw#left", at(50, 0, 0)}},
			[]placement{{"root", "screw", at(50, 0, 0)}, {"root", "screw#left", at(0, 0, 0)}},
			[]string{"screw 50.000 mm 0.000°", "screw#left 50.000 mm 0.000°"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			if _, got := moves(t, c.base, c.head, offset); !slices.Equal(got, c.want) {
				t.Errorf("%q", got)
			}
		})
	}
}

// The old one is where it was, so there is no doubt which one is new.
func TestANewPartBesideAnEqualOneThatTurned(t *testing.T) {
	b := assemblyOf(t, []placement{{"root", "nut", graph.Identity}})
	h := assemblyOf(t, []placement{{"root", "nut#2", at(0, 0, 20)}, {"root", "nut", turned(1)}})
	r, err := Compute(b, h, match.Match(b, h, match.Combined), allDifferent{})
	if err != nil {
		t.Fatal(err)
	}
	if got := shown(r); !slices.Equal(got, []string{"added instance root / nut#2 (nut) 1 2", "position_modified instance root / nut (nut)"}) {
		t.Errorf("%q", got)
	}
}

// Some exporters save every copy of a part as a part of its own, with a running number.
func TestEqualPartsSavedOneByOneKeepTheirPlaces(t *testing.T) {
	row := func(names string, x ...float64) (out []placement) {
		for i, name := range strings.Fields(names) {
			out = append(out, placement{"root", name, at(x[i], 0, 0)})
		}
		return append(out, placement{"root", "plate", at(0, 50, 0)})
	}
	equal := func(d *extraction.Definition) {
		if d.SourceID = "id of " + d.Name; d.Name != "plate" {
			d.Geometry = "one shape for all"
		}
	}
	for _, c := range []struct {
		name       string
		base, head []placement
		want       []string
	}{
		{"the first of three is gone and the others got new numbers",
			row("screw_1 screw_2 screw_3", 0, 10, 20), row("screw_1 screw_2", 10, 20),
			[]string{"metadata_changed definition screw_1", "metadata_changed definition screw_2",
				"metadata_changed instance screw_1", "metadata_changed instance screw_2", "removed definition screw_1 1 0"}},
		{"two with names of their own changed places",
			row("left right", 0, 10), row("left right", 10, 0), []string{"position_modified instance root / left (left)", "position_modified instance root / right (right)"}},
	} {
		b, h := assemblyOf(t, c.base, equal), assemblyOf(t, c.head, equal)
		r, err := Compute(b, h, match.Match(b, h, match.Combined), allDifferent{})
		if err != nil {
			t.Fatal(err)
		}
		if got := shown(r); !slices.Equal(got, c.want) {
			t.Errorf("%s: %q", c.name, got)
		}
	}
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
		{"a sub-assembly left behind by a turn about its round pin", model(), move(model(), aboutPin, all[:8]...), []string{"gripper 10.541 mm 90.000° stayed"}},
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

type alignedBy graph.Mat

func (m alignedBy) Compare(pairs []GeomPair) (map[GeomPair]GeomResult, error) {
	raw := make([]any, len(m))
	for i, v := range m {
		raw[i] = v
	}
	out := map[GeomPair]GeomResult{}
	for _, p := range pairs {
		out[p] = GeomResult{State: "equivalent", Evidence: map[string]any{"transform": raw}}
	}
	return out, nil
}

// The distance is how far the centre of a part moved. The origin of its coordinate
// system can be far from the part, and then a turn swings it a long way.
func TestDistanceIsMeasuredAtTheCentre(t *testing.T) {
	// solid puts the centre of a part at a point of its own coordinate system.
	solid := func(name string, volume, x, y, z float64) func(*extraction.Definition) {
		return func(d *extraction.Definition) {
			if d.Name == name {
				d.Props.Solids, d.Props.Volume, d.Props.Centroid = 1, volume, [3]float64{x, y, z}
			}
		}
	}
	about := func(x, y, z, angle float64) graph.Mat { return at(x, y, z).Mul(turned(angle)).Mul(at(-x, -y, -z)) }
	const angle = 70.9 * math.Pi / 180
	one := func(m graph.Mat) []placement {
		return []placement{{"root", "frame", graph.Identity}, {"root", "plate", graph.Identity}, {"root", "spring", m}}
	}
	// A sub-assembly whose origin is far from its parts.
	far := func(m graph.Mat, names ...string) []placement {
		name, nut := "tensioner", "nut"
		if len(names) > 0 {
			nut = names[0]
		}
		return []placement{{"root", "frame", graph.Identity}, {"root", "plate", graph.Identity}, {"root", name, m},
			{name, nut, at(100, 0, 0)}, {name, "rod", at(104, 0, 0)}}
	}
	inside := func(ps []placement, name string, m graph.Mat) []placement {
		for i, p := range ps {
			if p.name == name {
				ps[i].at = p.at.Mul(m)
			}
		}
		return ps
	}
	shifted := func(ps []placement) []placement {
		for i, p := range ps {
			if p.parent == "root" {
				ps[i].at = at(500, 0, 0).Mul(p.at)
			}
		}
		return append(ps, placement{"root", "panel", at(500, 0, 0)}, placement{"root", "cover", at(500, 0, 0)})
	}
	twice := func(jaw float64) []placement {
		return []placement{{"root", "frame", graph.Identity}, {"root", "gripper", graph.Identity},
			{"root", "gripper#2", at(0, 300, 0).Mul(turned(math.Pi))}, {"gripper", "body", graph.Identity}, {"gripper", "jaw", at(jaw, 0, 0)}}
	}
	still := graph.Identity
	many := func(ps []placement) []placement {
		for i := range 5 {
			ps = append(ps, placement{"root", string(rune('a' + i)), at(float64(i)*50, 0, 0)})
		}
		return ps
	}
	whole := func(ps []placement) []placement {
		for i, p := range ps {
			if p.parent == "root" {
				ps[i].at = turned(1).Mul(p.at)
			}
		}
		return ps
	}
	// The sub-assembly inside another one, which turned around it.
	nested := func(ps []placement) []placement {
		turn := still
		if ps[2].at != still {
			turn = about(102, 0, 0, math.Pi/2)
		}
		ps[2].parent = "arm"
		return append(ps, placement{"root", "arm", turn})
	}
	// The sub-assembly has other axes, and its parts make up for that.
	reframed := func(m graph.Mat) []placement {
		ps := far(m.Mul(turned(math.Pi / 2)))
		for i := range ps[3:] {
			ps[3+i].at = turned(-math.Pi / 2).Mul(ps[3+i].at)
		}
		return ps
	}
	edited := func(ps []placement) []placement {
		ps[3].name, ps[4].name = ps[3].name+"!", ps[4].name+"!"
		return ps
	}
	for _, c := range []struct {
		name       string
		base, head []placement
		shape      []func(*extraction.Definition)
		want       []string
	}{
		{"a part that turned about its centre", one(still), one(about(80, 0, 0, angle)),
			[]func(*extraction.Definition){solid("spring", 5, 80, 0, 0)}, []string{"spring 0.000 mm 70.900°"}},
		{"a part that also moved a little", one(still), one(at(0.3, 0, 0).Mul(about(80, 0, 0, angle))),
			[]func(*extraction.Definition){solid("spring", 5, 80, 0, 0)}, []string{"spring 0.300 mm 70.900°"}},
		{"a part that only moved", one(still), one(at(3, 4, 0)),
			[]func(*extraction.Definition){solid("spring", 5, 80, 0, 0)}, []string{"spring 5.000 mm 0.000°"}},
		{"a part that turned about its origin", one(still), one(turned(math.Pi / 2)),
			[]func(*extraction.Definition){solid("spring", 5, 80, 0, 0)}, []string{"spring 113.137 mm 90.000°"}},
		{"a tiny turn", one(still), one(about(1000, 0, 0, 2e-5)),
			[]func(*extraction.Definition){solid("spring", 5, 1000, 0, 0)}, []string{"spring 0.000 mm 0.001°"}},
		{"a surface without volume", one(still), one(about(80, 0, 0, angle)),
			[]func(*extraction.Definition){func(d *extraction.Definition) {
				// The volume integral of an open surface depends on where the origin is.
				d.Props.Volume, d.Props.Centroid, d.Props.BBox = 1e-6, [3]float64{1e6, 0, 0}, [6]float64{70, -1, -1, 90, 1, 1}
			}}, []string{"spring 0.000 mm 70.900°"}},
		{"a part without measurements", one(still), one(at(3, 0, 0).Mul(turned(angle))),
			[]func(*extraction.Definition){func(d *extraction.Definition) { d.Props = nil }}, []string{"spring 3.000 mm 70.900°"}},
		{"a sub-assembly that turned about its heavy part", far(still), far(about(100, 0, 0, math.Pi/2)),
			[]func(*extraction.Definition){solid("nut", 30, 0, 0, 0), solid("rod", 10, 0, 0, 0)}, []string{"tensioner 1.414 mm 90.000°"}},
		{"a sub-assembly of surfaces", far(still), far(about(102, 0, 0, math.Pi/2)), nil, []string{"tensioner 0.000 mm 90.000°"}},
		{"a sub-assembly with an edited part", far(still), far(about(102, 0, 0, math.Pi/2), "nut!"), nil, []string{"tensioner 0.000 mm 90.000°"}},
		{"a part that also moved inside a sub-assembly", far(still), inside(far(at(5, 0, 0)), "nut", at(20, 0, 0)), nil,
			[]string{"nut 25.000 mm 0.000°", "tensioner 5.000 mm 0.000°"}},
		{"a sub-assembly that slid while every part moved in it", far(still), inside(inside(far(at(5, 0, 0)), "nut", turned(math.Pi/2)), "rod", at(0, 0, 30)),
			[]func(*extraction.Definition){solid("nut", 10, 0, 0, 0), solid("rod", 30, 0, 0, 0)},
			[]string{"nut 5.000 mm 90.000°", "rod 30.414 mm 0.000°", "tensioner 23.049 mm 0.000°"}},
		{"the same in a model that turned", many(far(still)), whole(many(inside(inside(far(at(5, 0, 0)), "nut", turned(math.Pi/2)), "rod", at(0, 0, 30)))),
			[]func(*extraction.Definition){solid("nut", 30, 0, 0, 0), solid("rod", 10, 0, 0, 0)},
			[]string{"nut 5.000 mm 90.000°", "rod 30.414 mm 0.000°", "tensioner 9.014 mm 0.000°"}},
		{"a sub-assembly whose parts all turned alike in it", far(still), inside(inside(far(at(5, 0, 0)), "nut", turned(math.Pi/2)), "rod", turned(math.Pi/2)), nil,
			[]string{"nut 5.000 mm 90.000°", "rod 5.000 mm 90.000°", "tensioner 5.000 mm 90.000°"}},
		{"a sub-assembly that turned while every part moved in it", far(still),
			inside(inside(far(about(102, 0, 0, math.Pi/2)), "nut", turned(-math.Pi/2)), "rod", at(0, 0, 30)), nil,
			[]string{"nut 2.828 mm 0.000°", "rod 30.133 mm 90.000°", "tensioner 15.000 mm 90.000°"}},
		{"a nested sub-assembly that slid while every part moved in it", nested(far(still)),
			nested(inside(inside(far(at(5, 0, 0)), "nut", turned(math.Pi/2)), "rod", at(0, 0, 30))), nil,
			[]string{"arm 15.811 mm 90.000°", "nut 3.606 mm 180.000°", "rod 30.871 mm 90.000°", "tensioner 15.811 mm 90.000°"}},
		{"a sub-assembly with a new frame that also slid", far(still), reframed(at(5, 0, 0)), nil,
			[]string{"nut 5.000 mm 0.000°", "rod 5.000 mm 0.000°", "tensioner 5.000 mm 0.000°"}},
		{"a sub-assembly of edited parts with a new frame that slid", far(still), edited(reframed(at(5, 0, 0))), nil,
			[]string{"nut 5.000 mm 0.000°", "rod 5.000 mm 0.000°", "tensioner 5.000 mm 0.000°"}},
		{"a sub-assembly with a new frame that slid while one part turned", far(still), inside(reframed(at(5, 0, 0)), "nut", turned(math.Pi/9)), nil,
			[]string{"nut 5.000 mm 20.000°", "rod 5.000 mm 0.000°", "tensioner 5.000 mm 0.000°"}},
		{"a sub-assembly with a new frame that turned with its heavy part", far(still),
			inside(reframed(about(100, 0, 0, math.Pi/4)), "rod", turned(-math.Pi/9)),
			[]func(*extraction.Definition){solid("nut", 30, 0, 0, 0), solid("rod", 10, 0, 0, 0)},
			[]string{"nut 0.000 mm 45.000°", "rod 3.061 mm 25.000°", "tensioner 0.765 mm 45.000°"}},
		{"a sub-assembly that slid while its parts turned about different axes", far(still),
			inside(inside(far(at(5, 0, 0)), "nut", turned(math.Pi/2)), "rod", graph.Mat{1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1}), nil,
			[]string{"nut 5.000 mm 90.000°", "rod 5.000 mm 90.000°", "tensioner 5.000 mm 0.000°"}},
		{"a sub-assembly of edited parts that turned", far(still), edited(far(about(102, 0, 0, math.Pi/2))), nil, []string{"tensioner 0.000 mm 90.000°"}},
		{"a sub-assembly in a model that moved", append(far(still), placement{"root", "panel", still}, placement{"root", "cover", still}), shifted(far(about(102, 0, 0, angle))), nil,
			[]string{"tensioner 0.000 mm 70.900°"}},
		{"a part of a sub-assembly that is there twice", twice(0), twice(5), nil, []string{"jaw 5.000 mm 0.000°"}},
	} {
		if _, got := moves(t, c.base, c.head, c.shape...); !slices.Equal(got, c.want) {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}

	// An edited part has no common origin, so its two centres are compared.
	longer := func(d *extraction.Definition) {
		if d.Name == "spring" {
			d.Props.Solids, d.Props.Volume, d.Props.Centroid[0] = 1, 5, 80
			if strings.HasPrefix(d.Geometry, "new") {
				d.Props.Centroid[0] = 90
			}
		}
	}
	changed := one(at(3, 0, 0))
	changed[2].name = "spring!"
	if _, got := moves(t, one(still), changed, longer); !slices.Equal(got, []string{"spring 13.000 mm 0.000°"}) {
		t.Errorf("an edited part: got %q", got)
	}
	// Its axes are not known either, so it is not said to have turned.
	spun := one(about(80, 0, 0, math.Pi/2))
	spun[2].name = "spring!"
	if _, got := moves(t, one(still), spun, longer); !slices.Equal(got, []string{"spring 10.000 mm 0.000°"}) {
		t.Errorf("an edited part that turned: got %q", got)
	}
	// Without one of the centres only the two origins can be compared.
	unmeasured := func(d *extraction.Definition) {
		if longer(d); strings.HasPrefix(d.Geometry, "new") {
			d.Props = nil
		}
	}
	if _, got := moves(t, one(still), changed, unmeasured); !slices.Equal(got, []string{"spring 3.000 mm 0.000°"}) {
		t.Errorf("an edited part without measurements: got %q", got)
	}

	// The model moved by 100 mm. The first gripper went 30 mm further and its body another
	// 100 mm. The third one fell 35 mm short of the model. In the second one only the body came along, so the
	// jaw is reported where it was left behind.
	pair := func(first, body float64, shift graph.Mat) []placement {
		ps := []placement{{"root", "gripper", at(first, 0, 0)}, {"root", "gripper#2", at(0, 300, 0)}, {"root", "gripper#3", at(first/2, 600, 0)},
			{"gripper", "body", at(body, 0, 0)}, {"gripper", "jaw", at(10, 0, 0)}}
		for i := range 8 {
			ps = append(ps, placement{"root", string(rune('a' + i)), shift.Mul(at(float64(i)*50, 0, 0))})
		}
		return ps
	}
	want := []string{"body 130.000 mm 0.000°", "gripper 80.000 mm 0.000°", "gripper#3 15.000 mm 0.000°", "jaw 100.000 mm 0.000° stayed"}
	if _, got := moves(t, pair(0, 0, still), pair(130, 100, at(100, 0, 0))); !slices.Equal(got, want) {
		t.Errorf("a part left behind in one of two places: got %q, want %q", got, want)
	}

	// The exporter also put the origin elsewhere in the same part.
	origin := at(0, 0, 40)
	for _, c := range []struct {
		move graph.Mat
		want []string
	}{{about(80, 0, 0, angle), []string{"spring 0.000 mm 70.900°"}}, {at(0, 2, 0), []string{"spring 2.000 mm 0.000°"}}, {still, []string{}}} {
		centre := func(d *extraction.Definition) {
			d.Props.Solids, d.Props.Volume, d.Props.Centroid = 1, 5, [3]float64{80, 0, 0}
			if strings.HasPrefix(d.Geometry, "new") {
				d.Props.Centroid[2] = -40
			}
		}
		head := one(c.move.Mul(origin))
		head[2].name = "spring!"
		if _, got := movesWith(t, alignedBy(origin), one(still), head, centre); !slices.Equal(got, c.want) {
			t.Errorf("a new origin: got %q, want %q", got, c.want)
		}
	}
	slid := inside(inside(far(at(5, 0, 0)), "nut", at(0, 0, 30).Mul(origin)), "rod", at(0, 0, 10))
	slid[3].name = "nut!"
	moved := func(d *extraction.Definition) {
		if d.Props.Solids = 1; strings.HasPrefix(d.Geometry, "new") {
			d.Props.Centroid = [3]float64{0, 0, -40}
		}
	}
	want = []string{"nut 30.414 mm 0.000°", "rod 11.180 mm 0.000°", "tensioner 20.616 mm 0.000°"}
	if _, got := movesWith(t, alignedBy(origin), far(still), slid, moved); !slices.Equal(got, want) {
		t.Errorf("a new origin in a sub-assembly: got %q, want %q", got, want)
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

// sameShape says that every pair of parts is equal once the new one is placed with it.
type sameShape graph.Mat

func (m sameShape) Compare(pairs []GeomPair) (map[GeomPair]GeomResult, error) {
	transform := []any{}
	for _, v := range m {
		transform = append(transform, v)
	}
	out := map[GeomPair]GeomResult{}
	for _, p := range pairs {
		out[p] = GeomResult{State: "equivalent", Evidence: map[string]any{"transform": transform}}
	}
	return out, nil
}

func TestTurnsAboutTheOwnAxis(t *testing.T) {
	flip := graph.Mat{1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1}
	side := graph.Mat{0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1}
	about := func(x, z float64, turn graph.Mat) graph.Mat { return at(x, 0, z).Mul(turn).Mul(at(-x, 0, -z)) }
	dowel := extraction.Props{PrincipalMoments: [3]float64{2, 2, 1}, PrincipalAxes: [][3]float64{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}},
		Centroid: [3]float64{0, 0, 10}, BBox: [6]float64{-3, -3, 0, 3, 3, 20}, Dims: [3]float64{6, 6, 20}}
	bolt := dowel
	bolt.Centroid[2] = 14 // the head is at the top
	revision := func(geometry string, p extraction.Props, m graph.Mat) *graph.Assembly {
		a, err := graph.New(&extraction.Extraction{Roots: []string{"root"}, Definitions: []extraction.Definition{
			{Key: "root", Name: "root", Kind: "assembly"}, {Key: "part", Name: "part", Kind: "part", Geometry: geometry, Props: &p},
		}, Instances: []extraction.Instance{{Key: "e", Parent: "root", Child: "part", Name: "part", Transform: m}}})
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	// The exporter put the part 30 mm from its origin.
	exported, reexported := at(30, 0, 0), bolt
	reexported.Centroid[0] = 30
	for _, c := range []struct {
		name   string
		part   extraction.Props
		motion graph.Mat
		moved  bool
	}{
		{"a bolt that turned about its axis", bolt, turned(0.7), false},
		{"a bolt turned end for end", bolt, about(0, 14, flip), true},
		{"a bolt turned end for end and about its axis", bolt, about(0, 14, flip).Mul(turned(0.7)), true},
		{"a dowel turned end for end", dowel, about(0, 10, flip), false},
		{"a dowel laid on its side", dowel, about(0, 10, side), true},
		{"a bolt that swung about a point far from it", bolt, about(30, 0, turned(math.Pi/2)), true},
	} {
		compare := func(name string, h *graph.Assembly) {
			b := revision("geometry of the part", c.part, graph.Identity)
			r, err := Compute(b, h, match.Match(b, h, match.Combined), sameShape(exported.RigidInverse()))
			if err != nil {
				t.Fatal(err)
			}
			if moved := r.Counts[PositionModified] == 1; moved != c.moved || (r.SymmetricSpins == 1) == c.moved || len(r.Changes) != r.Counts[PositionModified] {
				t.Errorf("%s%s: %d spins, changes %+v", c.name, name, r.SymmetricSpins, r.Changes)
			}
		}
		compare("", revision("geometry of the part", c.part, c.motion))
		if c.part.Centroid == bolt.Centroid {
			compare(", with a new origin", revision("new geometry of the part", reexported, c.motion.Mul(exported.RigidInverse())))
		}
	}
}

// Nobody sees a round part turn about its own axis, and the shape check can align it at any
// angle. Only the turn of the axis is told.
func TestTheTurnOfARoundPartIsThatOfItsAxis(t *testing.T) {
	tilt := func(degrees float64) graph.Mat {
		c, s := math.Cos(degrees*math.Pi/180), math.Sin(degrees*math.Pi/180)
		return graph.Mat{1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1}
	}
	spun := turned(168.242 * math.Pi / 180)
	head := func(d *extraction.Definition) { // the centre of a bolt is nearer to its head
		if d.Name == "pin bolt" {
			d.Props.Solids, d.Props.Volume, d.Props.Centroid, d.Props.BBox = 1, 5, [3]float64{0, 0, 2}, [6]float64{-3, -3, -10, 3, 3, 10}
		}
	}
	one := func(name string, m graph.Mat) []placement {
		return []placement{{"root", "frame", graph.Identity}, {"root", "plate", graph.Identity}, {"root", name, m}}
	}
	for _, c := range []struct {
		part   string
		motion graph.Mat
		want   string
	}{
		{"pin bolt", at(30, 0, 0).Mul(spun), "30.000 mm 0.000°"},
		{"pin bolt", at(30, 0, 0).Mul(at(0, 0, 2)).Mul(tilt(20)).Mul(at(0, 0, -2)).Mul(spun), "30.000 mm 20.000°"},
		{"pin bolt", at(30, 0, 4).Mul(tilt(180)).Mul(spun), "30.000 mm 180.000°"},
		{"pin", at(30, 0, 0).Mul(tilt(180)).Mul(spun), "30.000 mm 0.000°"}, // both ends of a pin are the same
		{"bracket", at(30, 0, 0).Mul(spun), "30.000 mm 168.242°"},
	} {
		// The placement can say it, or the alignment of a shape that sits elsewhere in its own frame.
		_, got := moves(t, one(c.part, graph.Identity), one(c.part, c.motion), head)
		_, new := movesWith(t, sameShape(c.motion.RigidInverse()), one(c.part, graph.Identity), one(c.part+"!", graph.Identity), head)
		if want := []string{c.part + " " + c.want}; !slices.Equal(got, want) || !slices.Equal(new, want) {
			t.Errorf("got %q, and %q from the shape check, want %q", got, new, want)
		}
	}

	// A sub-assembly turns with its parts, but not with a round part that turned about its axis.
	group := func(m graph.Mat, parts ...string) []placement {
		ps := []placement{{"root", "frame", graph.Identity}, {"root", "plate", graph.Identity}, {"root", "gripper", m}}
		for i, part := range parts {
			ps = append(ps, placement{"gripper", part, at(0, 0, float64(i)*20)})
		}
		return ps
	}
	about := func(m graph.Mat) graph.Mat { return at(30, 0, 0).Mul(m) }
	for _, c := range []struct {
		motion graph.Mat
		parts  []string // "!" marks one with a new shape
		want   []string
	}{
		{graph.Identity, []string{"pin!"}, []string{"gripper 30.000 mm 0.000°", "pin 30.000 mm 0.000°"}},
		{tilt(20), []string{"pin!"}, []string{"gripper 30.000 mm 20.000°", "pin 30.000 mm 20.000°"}},
		{turned(0.5), []string{"pin"}, []string{"gripper 30.000 mm 28.648°"}},
		{turned(0.5), []string{"pin!"}, []string{"gripper 30.000 mm 28.648°", "pin 30.000 mm 0.000°"}},
		{turned(0.5), []string{"jaw", "pin"}, []string{"gripper 30.000 mm 28.648°"}},
	} {
		old := make([]string, len(c.parts))
		for i, part := range c.parts {
			old[i] = strings.TrimSuffix(part, "!")
		}
		if _, got := movesWith(t, sameShape(spun), group(graph.Identity, old...), group(about(c.motion), c.parts...)); !slices.Equal(got, c.want) {
			t.Errorf("%q: got %q, want %q", c.parts, got, c.want)
		}
	}
	// Its only part leans, and turned about its axis too.
	want := []string{"gripper 30.000 mm 20.000°", "pin 30.000 mm 20.000°"}
	if _, got := movesWith(t, sameShape(tilt(20).Mul(spun).RigidInverse()), group(graph.Identity, "pin"), group(about(graph.Identity), "pin!")); !slices.Equal(got, want) {
		t.Errorf("a pin that leans: got %q, want %q", got, want)
	}
	// Two pins that point in different ways do show how the group turned.
	cross := func(m, turn graph.Mat) []placement {
		return append(group(m), placement{"gripper", "pin", turn}, placement{"gripper", "pin 2", turn.Mul(tilt(90))})
	}
	want = []string{"gripper 30.000 mm 28.648°", "pin 2 30.000 mm 28.648°", "pin 30.000 mm 0.000°"}
	if _, got := moves(t, cross(graph.Identity, graph.Identity), cross(about(graph.Identity), turned(0.5))); !slices.Equal(got, want) {
		t.Errorf("crossed pins: got %q, want %q", got, want)
	}
}

// The matcher holds equal parts against the nearest place. A screw then seems to have turned about its
// own axis when it is held against the place of another one. Every other turn is real.
func TestEqualScrewsThatMovedDidNotTurn(t *testing.T) {
	way := func(degrees float64) graph.Mat { return turned(degrees * math.Pi / 180) }
	side := graph.Mat{1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1}
	for _, c := range []struct {
		name          string
		part          [2]string
		differ        float64 // by which share of the largest the equal moments differ
		before, after [2]graph.Mat
		want          []string
	}{
		{"two screws in another order", [2]string{"pin", "pin#2"}, 7e-5,
			[2]graph.Mat{way(0), at(30, 0, 0).Mul(way(100))}, [2]graph.Mat{at(12, 0, 0).Mul(way(100)), at(42, 0, 0).Mul(way(0))},
			[]string{"pin 12.000 mm 0.000°", "pin#2 12.000 mm 0.000°"}},
		{"both were turned", [2]string{"pin", "pin#2"}, 7e-5,
			[2]graph.Mat{way(0), at(30, 0, 0)}, [2]graph.Mat{at(12, 0, 0).Mul(way(90)), at(42, 0, 0).Mul(way(90))},
			[]string{"pin 12.000 mm 90.000°", "pin#2 12.000 mm 90.000°"}},
		{"one was turned like the other", [2]string{"pin", "pin#2"}, 7e-5,
			[2]graph.Mat{way(0), at(30, 0, 0).Mul(way(90))}, [2]graph.Mat{at(12, 0, 0).Mul(way(90)), at(42, 0, 0).Mul(way(90))},
			[]string{"pin 12.000 mm 90.000°", "pin#2 12.000 mm 0.000°"}},
		{"two that point to different sides", [2]string{"pin", "pin#2"}, 7e-5,
			[2]graph.Mat{way(0), at(30, 0, 0).Mul(side)}, [2]graph.Mat{at(12, 0, 0).Mul(side), at(42, 0, 0)},
			[]string{"pin 12.728 mm 90.000°", "pin#2 12.728 mm 90.000°"}},
		{"names that say which is which", [2]string{"pin", "pin#left"}, 7e-5,
			[2]graph.Mat{way(0), at(30, 0, 0).Mul(way(100))}, [2]graph.Mat{at(12, 0, 0).Mul(way(100)), at(42, 0, 0).Mul(way(0))},
			[]string{"pin 12.000 mm 100.000°", "pin#left 12.000 mm 100.000°"}},
		{"two that are not round", [2]string{"pin", "pin#2"}, 3e-4,
			[2]graph.Mat{way(0), at(30, 0, 0).Mul(way(100))}, [2]graph.Mat{at(12, 0, 0).Mul(way(100)), at(42, 0, 0).Mul(way(0))},
			[]string{"pin 12.000 mm 100.000°", "pin#2 12.000 mm 100.000°"}},
		// The flat of a shaft puts its centre a little off the axis, so it moves when the shaft turns.
		{"two shafts with a flat, turned in their places", [2]string{"pin", "pin#2"}, 7e-5,
			[2]graph.Mat{way(0), at(30, 0, 0).Mul(way(90))}, [2]graph.Mat{at(0.17, 0, 0).Mul(way(90)), at(30.17, 0, 0).Mul(way(0))},
			[]string{"pin 0.170 mm 90.000°", "pin#2 0.170 mm 90.000°"}},
	} {
		thread := func(d *extraction.Definition) {
			if d.Name == "pin" {
				d.Props.PrincipalMoments = [3]float64{1, 1 + 2*c.differ, 2}
				d.Props.BBox, d.Props.Dims = [6]float64{-3, -3, -3, 3, 3, 9}, [3]float64{6, 6, 12}
			}
		}
		model := func(at [2]graph.Mat) []placement {
			return []placement{{"root", "frame", graph.Identity}, {"root", "plate", graph.Identity}, {"root", c.part[0], at[0]}, {"root", c.part[1], at[1]}}
		}
		if _, got := moves(t, model(c.before), model(c.after), thread); !slices.Equal(got, c.want) {
			t.Errorf("%s: %q", c.name, got)
		}
	}
}

// boxAfter is the bounding box of a box that was moved.
func boxAfter(m graph.Mat, box [6]float64) (out [6]float64) {
	for r := range 3 {
		out[r] = m[r*4+3]
		out[r+3] = out[r]
		for c := range 3 {
			a, b := m[r*4+c]*box[c], m[r*4+c]*box[c+3]
			out[r] += min(a, b)
			out[r+3] += max(a, b)
		}
	}
	return out
}

// A file can hold one part and nothing else, or an assembly with only that part. Both tell the same.
func TestTheOnlyPartOfAFile(t *testing.T) {
	flip := graph.Mat{-1, 0, 0, 100, 0, 1, 0, 0, 0, 0, -1, 6, 0, 0, 0, 1} // turned over in place
	plate := extraction.Props{Solids: 1, Volume: 35698, PrincipalMoments: [3]float64{1, 2, 3}, Dims: [3]float64{100, 60, 6},
		PrincipalAxes: [][3]float64{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}, Centroid: [3]float64{50.25, 30, 3}, BBox: [6]float64{0, 0, 0, 100, 60, 6}}
	bolt := plate
	bolt.PrincipalMoments, bolt.Centroid = [3]float64{2, 2, 1}, [3]float64{0, 0, 14}
	revision := func(assembly bool, geometry string, p extraction.Props) *graph.Assembly {
		e := &extraction.Extraction{Roots: []string{"part"}, Definitions: []extraction.Definition{{Key: "part", Name: "plate", Kind: "part", Geometry: geometry, Props: &p}}}
		if assembly {
			e.Roots, e.Definitions = []string{"root"}, append(e.Definitions, extraction.Definition{Key: "root", Name: "root", Kind: "assembly"})
			e.Instances = []extraction.Instance{{Key: "e", Parent: "root", Child: "part", Name: "plate", Transform: graph.Identity}}
		}
		a, err := graph.New(e)
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	for _, c := range []struct {
		name   string
		part   extraction.Props
		motion graph.Mat
		mm     float64 // -1: nothing is listed
		deg    float64
		turned bool // the report says that the shape is the same after a turn
		spins  int
	}{
		{"written again", plate, graph.Identity, -1, 0, false, 0},
		{"written again with rounding", plate, at(1e-6, -1e-6, 0), -1, 0, false, 0},
		{"turned over", plate, flip, 0.5, 180, true, 0},
		{"turned over further along", plate, at(30, 0, 0).Mul(flip), 29.5, 180, true, 0},
		{"tilted", plate, at(50.25, 30, 0).Mul(turned(math.Pi / 180)).Mul(at(-50.25, -30, 0)), 0, 1, false, 0},
		{"tilted about X", plate, at(0, 30, 3).Mul(graph.Mat{1, 0, 0, 0, 0, 0.8, -0.6, 0, 0, 0.6, 0.8, 0, 0, 0, 0, 1}).Mul(at(0, -30, -3)), 0, 36.869898, false, 0},
		{"moved", plate, at(30, 0, 0), 30, 0, false, 0},
		{"a bolt that turned about its axis", bolt, turned(0.7), -1, 0, false, 1},
		{"a bolt that moved and turned about its axis", bolt, at(30, 0, 0).Mul(turned(math.Pi / 2)), 30, 0, false, 0},
	} {
		for _, assembly := range []bool{false, true} {
			after := c.part
			after.Centroid = c.motion.Mul(translation(c.part.Centroid)).Translation()
			after.BBox = boxAfter(c.motion, c.part.BBox)
			b, h := revision(assembly, "old", c.part), revision(assembly, "new", after)
			r, err := Compute(b, h, match.Match(b, h, match.Combined), sameShape(c.motion.RigidInverse()))
			if err != nil {
				t.Fatal(err)
			}
			if r.SymmetricSpins != c.spins || r.Registration != nil || len(r.Changes) != r.Counts[PositionModified] || (len(r.Changes) == 1) != (c.mm >= 0) {
				t.Errorf("%s, assembly %t: %d spins, shift %+v, changes %+v", c.name, assembly, r.SymmetricSpins, r.Registration, r.Changes)
				continue
			}
			if len(r.Changes) == 0 {
				continue
			}
			change := r.Changes[0]
			ev := change.Evidence.(map[string]any)
			if ev["world_translation_mm"] != c.mm || ev["world_rotation_deg"] != c.deg || (ev["same_shape_after_turn"] == true) != c.turned {
				t.Errorf("%s, assembly %t: %v", c.name, assembly, ev)
			}
			if !assembly && (change.Level != "definition" || change.Base != "part" || change.Head != "part" || change.Name != "plate") {
				t.Errorf("%s: %+v", c.name, change)
			}
		}
	}

	// Without a part as the root of both files nothing can be compared in place.
	for _, assembly := range []bool{false, true} {
		b, h := revision(assembly, "old", plate), revision(!assembly, "new", plate)
		r, err := Compute(b, h, match.Match(b, h, match.Combined), sameShape(flip.RigidInverse()))
		if err != nil || r.Counts[PositionModified] != 0 || len(r.Changes) == 0 {
			t.Errorf("a part and an assembly, %t: %+v, %v", assembly, r, err)
		}
	}

	if sameBox(nil, &plate) || sameBox(&plate, nil) {
		t.Error("a part without measurements has no box to compare")
	}
	for by, same := range map[float64]bool{0.0025: true, 0.02: false} { // rounding, and a tilt of about 0.01 degrees
		if other := (extraction.Props{BBox: [6]float64{30, 0, 0, 130 + by, 60, 6}}); sameBox(&plate, &other) != same {
			t.Errorf("a box that is %g mm longer", by)
		}
	}

	edited := plate
	edited.Centroid[0] = 80
	b, h := revision(false, "old", plate), revision(false, "new", edited)
	r, err := Compute(b, h, match.Match(b, h, match.Combined), allDifferent{})
	if err != nil || len(r.Changes) != 1 || r.Counts[GeometryModified] != 1 {
		t.Errorf("an edit is not a move: %+v, %v", r, err)
	}

	// The report only says that a feature may have moved when that can be: not among other
	// parts, not for a turn of the placement, and not when the part did not turn after all.
	one := func(name string, m graph.Mat) []placement { return []placement{{"root", name, m}} }
	two := func(name string) []placement {
		return append(one(name, graph.Identity), placement{"root", "part#2", at(0, 200, 0)})
	}
	still, back := graph.Identity, flip.RigidInverse()
	for _, c := range []struct {
		name       string
		base, head []placement
		align      graph.Mat
		says       bool
	}{
		{"a turned shape", one("part", still), one("part!", still), back, true},
		{"one of two parts", two("part"), two("part!"), back, false},
		{"a part that was added", one("part", still), two("part!"), back, false},
		{"a part that was removed", two("part"), one("part!", still), back, false},
		{"a turned placement of a shape that sits elsewhere", one("part", still), one("part!", flip), at(5, 0, 0), false},
		{"a turned shape in a placement that turned back", one("part", still), one("part!", at(30, 0, 0).Mul(back)), back, false},
	} {
		b, h := assemblyOf(t, c.base), assemblyOf(t, c.head)
		r, err := Compute(b, h, match.Match(b, h, match.Combined), sameShape(c.align))
		if err != nil || r.Counts[PositionModified] == 0 {
			t.Errorf("%s: %+v, %v", c.name, r, err)
			continue
		}
		for _, change := range r.Changes {
			if ev, ok := change.Evidence.(map[string]any); ok && change.Category == PositionModified && (ev["same_shape_after_turn"] == true) != c.says {
				t.Errorf("%s: %v", c.name, ev)
			}
		}
	}
}

func TestFacesThatAreNotDrawn(t *testing.T) {
	revision := func(undrawn ...int) *graph.Assembly {
		e := &extraction.Extraction{Roots: []string{"root"}, Definitions: []extraction.Definition{{Key: "root", Name: "assembly", Kind: "assembly"}}}
		for i, name := range []string{"gear", "gear", "cover", "plate"} {
			key := fmt.Sprint(i)
			e.Definitions = append(e.Definitions, extraction.Definition{Key: key, Name: name, Kind: "part", Geometry: name + "-geometry-of-the-part",
				Props: &extraction.Props{Volume: 1, UndrawnFaces: undrawn[i]}})
			at := graph.Identity
			at[3] = 100 * float64(i)
			e.Instances = append(e.Instances, extraction.Instance{Key: "e" + key, Parent: "root", Child: key, Name: name, Transform: at})
		}
		a, err := graph.New(e)
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	compare := func(b, h *graph.Assembly) *Report {
		r, err := Compute(b, h, match.Match(b, h, match.Combined), allDifferent{})
		if err != nil {
			t.Fatal(err)
		}
		if len(r.Changes) > 0 {
			t.Error("not drawn is not a change:", r.Changes)
		}
		return r
	}
	r := compare(revision(2, 2, 1, 0), revision(2, 2, 0, 0))
	if want := []Undrawn{{"cover", 1, 0}, {"gear", 2, 2}}; !slices.Equal(r.Undrawn, want) {
		t.Error(r.Undrawn)
	}
	if want := []Remark{{"left_out", "The 3D view leaves out 3 faces of 2 parts that could not be drawn.", false}}; !slices.Equal(r.Remarks, want) {
		t.Error(r.Remarks)
	}
	if r := compare(revision(0, 0, 0, 0), revision(0, 0, 0, 0)); r.Undrawn != nil || r.Remarks != nil {
		t.Error(r.Undrawn, r.Remarks)
	}
}

// Parts and assemblies with the same name, some of them gone, come in the same order in every run.
func TestTheReportIsTheSameInEveryRun(t *testing.T) {
	model := func(without ...string) *graph.Assembly {
		var ps []placement
		for i := range 8 {
			group := fmt.Sprintf("group%d", i)
			ps = append(ps, placement{"root", group, at(0, float64(i)*90, 0)}, placement{"root", fmt.Sprintf("bracket%d", i), at(float64(i)*90, 0, 0)})
			for _, part := range []string{"screw", "washer"} {
				if name := fmt.Sprintf("%s%d", part, i); !slices.Contains(without, part) {
					for j := range i + 1 { // equal names in different numbers
						ps = append(ps, placement{group, name, at(5, 0, float64(j)*3)})
					}
				}
			}
			ps = append(ps, placement{group, fmt.Sprintf("plate%d", i), at(9, 0, 0)})
		}
		return assemblyOf(t, ps)
	}
	b, h := model(), model("screw")
	for _, a := range []*graph.Assembly{b, h} { // an export without names of its own
		for k, d := range a.Defs {
			d.SourceID = "id of " + k
			if k != "root" {
				d.Name = strings.TrimRight(k, "01234567")
			}
		}
	}
	var want string
	for run := range 30 {
		r, err := Compute(b, h, match.Match(b, h, match.Combined), allDifferent{})
		if err != nil {
			t.Fatal(err)
		}
		got, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		if run == 0 {
			want = string(got)
			if len(r.Impacted) < 8 || len(r.GeometryBOM) < 8 || !strings.Contains(want, "geometry_hash") {
				t.Fatalf("the model does not show much: %s", want)
			}
		} else if string(got) != want {
			t.Fatalf("run %d differs", run)
		}
	}
}

// inRounding cannot tell the shapes apart from rounded ones, but knows how they lie on each other.
type inRounding graph.Mat

func (m inRounding) Compare(pairs []GeomPair) (map[GeomPair]GeomResult, error) {
	out, err := sameShape(m).Compare(pairs)
	for p, g := range out {
		g.State, g.Evidence[Rounding] = "inconclusive", 0.0023
		out[p] = g
	}
	return out, err
}

func TestShapesThatAgreeToWithinRounding(t *testing.T) {
	base := []placement{{"root", "a", graph.Identity}, {"root", "b", at(50, 0, 0)}}
	head := []placement{{"root", "a!", graph.Identity}, {"root", "b", at(50, 0, 0)}}
	flip := graph.Mat{-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1}
	b, h := assemblyOf(t, base), assemblyOf(t, head)
	for _, c := range []struct {
		eq    Equivalence
		moves int
	}{{inRounding(graph.Identity), 0}, {inRounding(flip), 1}} {
		r, err := Compute(b, h, match.Match(b, h, match.Combined), c.eq)
		if err != nil || r.Counts[GeometryUnknown] != 1 || r.Counts[PositionModified] != c.moves || len(r.Changes) != 1+c.moves {
			t.Errorf("%+v, %v", r, err)
		}
	}
}

// A program that reads the report gets lists, also from two equal assemblies, and no null for a
// color that one side does not have.
func TestReportsHaveNoNullLists(t *testing.T) {
	same := []placement{{"root", "a", graph.Identity}}
	painted := func(d *extraction.Definition) { d.Color = []float64{1, 0, 0} }
	equal, _ := moves(t, same, same)
	recolored, err := Compute(assemblyOf(t, same, painted), assemblyOf(t, same),
		match.Match(assemblyOf(t, same, painted), assemblyOf(t, same), match.Combined), nil)
	if err != nil || len(recolored.Changes) == 0 {
		t.Fatal(recolored, err)
	}
	for _, r := range []*Report{equal, recolored} {
		out, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(out), "null") {
			t.Errorf("%s", out)
		}
	}
}
