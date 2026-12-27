package stl

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func binaryBox(a, b, c float32, skipLast bool) []byte {
	corner := func(i int) [3]float32 {
		return [3]float32{a * float32(i>>2&1), b * float32(i>>1&1), c * float32(i&1)}
	}
	n := uint32(12)
	if skipLast {
		n = 11
	}
	out := bytes.NewBuffer(make([]byte, 80))
	binary.Write(out, binary.LittleEndian, n)
	count := 0
	for _, q := range [][4]int{{0, 1, 3, 2}, {4, 6, 7, 5}, {0, 4, 5, 1}, {2, 3, 7, 6}, {0, 2, 6, 4}, {1, 5, 7, 3}} {
		for _, t := range [][3]int{{q[0], q[1], q[2]}, {q[0], q[2], q[3]}} {
			if skipLast && count == 11 {
				break
			}
			out.Write(make([]byte, 12))
			binary.Write(out, binary.LittleEndian, [3][3]float32{corner(t[0]), corner(t[1]), corner(t[2])})
			out.Write(make([]byte, 2))
			count++
		}
	}
	return out.Bytes()
}

func asciiBox(a, b, c float64, skipLast bool) string {
	corner := func(i int) [3]float64 {
		return [3]float64{a * float64(i>>2&1), b * float64(i>>1&1), c * float64(i&1)}
	}
	var sb strings.Builder
	sb.WriteString("solid box\n")
	count := 0
	for _, q := range [][4]int{{0, 1, 3, 2}, {4, 6, 7, 5}, {0, 4, 5, 1}, {2, 3, 7, 6}, {0, 2, 6, 4}, {1, 5, 7, 3}} {
		for _, t := range [][3]int{{q[0], q[1], q[2]}, {q[0], q[2], q[3]}} {
			if skipLast && count == 11 {
				break
			}
			sb.WriteString("facet normal 0 0 0\nouter loop\n")
			for _, idx := range t {
				p := corner(idx)
				fmt.Fprintf(&sb, "vertex %.6f %.6f %.6f\n", p[0], p[1], p[2])
			}
			sb.WriteString("endloop\nendfacet\n")
			count++
		}
	}
	sb.WriteString("endsolid box\n")
	return sb.String()
}

func writeSTL(t *testing.T, name string, data []byte) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestReadWatertightAndOpenBinary(t *testing.T) {
	closedShape, err := Read(writeSTL(t, "closed.stl", binaryBox(10, 20, 30, false)))
	if err != nil {
		t.Fatalf("closed binary read failed: %v", err)
	}
	if !closedShape.Closed {
		t.Fatalf("expected closed box to have Closed=true")
	}
	if closedShape.Triangles != 12 {
		t.Fatalf("got %d triangles, want 12", closedShape.Triangles)
	}
	if math.Abs(closedShape.Volume-6000) > 1e-3 || math.Abs(closedShape.Area-2200) > 1e-3 {
		t.Fatalf("unexpected volume/area: %+v", closedShape)
	}

	openShape, err := Read(writeSTL(t, "open.stl", binaryBox(10, 20, 30, true)))
	if err != nil {
		t.Fatalf("open binary read failed: %v", err)
	}
	if openShape.Closed {
		t.Fatalf("expected box missing a triangle to have Closed=false")
	}
}

func TestReadWatertightAndOpenASCII(t *testing.T) {
	closedShape, err := Read(writeSTL(t, "closed.stl", []byte(asciiBox(10, 20, 30, false))))
	if err != nil {
		t.Fatalf("closed ascii read failed: %v", err)
	}
	if !closedShape.Closed {
		t.Fatalf("expected closed ASCII box to have Closed=true")
	}

	openShape, err := Read(writeSTL(t, "open.stl", []byte(asciiBox(10, 20, 30, true))))
	if err != nil {
		t.Fatalf("open ascii read failed: %v", err)
	}
	if openShape.Closed {
		t.Fatalf("expected open ASCII box to have Closed=false")
	}
}

func TestReadFlippedFaceIsOpen(t *testing.T) {
	data := binaryBox(10, 10, 10, false)
	// Swap vertex 1 and vertex 2 of the first triangle to flip its winding.
	o1 := 84 + 12 + 12
	o2 := 84 + 12 + 24
	for i := 0; i < 12; i++ {
		data[o1+i], data[o2+i] = data[o2+i], data[o1+i]
	}
	s, err := Read(writeSTL(t, "flipped.stl", data))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if s.Closed {
		t.Fatalf("expected box with one flipped triangle to have Closed=false")
	}
}

func TestReadZeroTriangle(t *testing.T) {
	emptyBin := make([]byte, 84)
	s, err := Read(writeSTL(t, "empty.stl", emptyBin))
	if err != nil {
		t.Fatalf("unexpected error for empty binary STL: %v", err)
	}
	if s.Triangles != 0 || s.Closed {
		t.Fatalf("expected Triangles=0 Closed=false, got %+v", s)
	}

	emptyASCII := []byte("solid empty\nendsolid empty\n")
	s, err = Read(writeSTL(t, "empty_ascii.stl", emptyASCII))
	if err != nil {
		t.Fatalf("unexpected error for empty ASCII STL: %v", err)
	}
	if s.Triangles != 0 || s.Closed {
		t.Fatalf("expected Triangles=0 Closed=false, got %+v", s)
	}
}

func TestReadNonFiniteRejected(t *testing.T) {
	data := binaryBox(10, 10, 10, false)
	binary.LittleEndian.PutUint32(data[84+12:], math.Float32bits(float32(math.NaN())))
	if _, err := Read(writeSTL(t, "nan.stl", data)); err == nil {
		t.Fatalf("expected error for binary STL with NaN vertex")
	}

	asciiNaN := strings.Replace(asciiBox(10, 10, 10, false), "0.000000 0.000000 0.000000", "NaN 0 0", 1)
	if _, err := Read(writeSTL(t, "nan_ascii.stl", []byte(asciiNaN))); err == nil {
		t.Fatalf("expected error for ASCII STL with NaN vertex")
	}

	asciiInf := strings.Replace(asciiBox(10, 10, 10, false), "0.000000 0.000000 0.000000", "+Inf 0 0", 1)
	if _, err := Read(writeSTL(t, "inf_ascii.stl", []byte(asciiInf))); err == nil {
		t.Fatalf("expected error for ASCII STL with Inf vertex")
	}
}

func TestTriangleCap(t *testing.T) {
	if maxSTLTriangles != 4_000_000 {
		t.Fatalf("unexpected maxSTLTriangles=%d", maxSTLTriangles)
	}
	if _, err := parseWithLimit(binaryBox(10, 10, 10, false), 11); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("expected ErrTooLarge for binary STL over limit, got %v", err)
	}
	if _, err := parseWithLimit([]byte(asciiBox(10, 10, 10, false)), 11); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("expected ErrTooLarge for ASCII STL over limit, got %v", err)
	}
}
