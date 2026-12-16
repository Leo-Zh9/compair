package match

import "testing"

func TestAssignMaximisesAndRespectsMinimum(t *testing.T) {
	got := assign([][]float64{{0.9, 0.8, 0.1}, {0.85, 0.2, 0.1}}, 0.5)
	if got[0] != 1 || got[1] != 0 {
		t.Fatalf("assignment %v, want [1 0]", got)
	}
	if got := assign([][]float64{{0.3}}, 0.5); got[0] != -1 {
		t.Fatal("a pair below the minimum score was assigned")
	}
}

func TestGenericNames(t *testing.T) {
	for _, n := range []string{"", "Part001", "Link0012", "Assembly 3", "body_17", "NAUO51"} {
		if !IsGeneric(n) {
			t.Errorf("%q should be generic", n)
		}
	}
	for _, n := range []string{"m5_screw", "linear_rail", "M3x25 SHCS:1"} {
		if IsGeneric(n) {
			t.Errorf("%q should not be generic", n)
		}
	}
	if stem("M3x25 SHCS:2") != stem("M3x25 SHCS:1") || stem("Bolt (3)") != "bolt" {
		t.Error("counter suffix not stripped")
	}
}
