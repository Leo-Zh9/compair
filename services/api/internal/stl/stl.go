// Package stl reads STL meshes and measures them, so printed-part files can be tied
// to the STEP parts they were exported from by shape rather than by file name.
package stl

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"
)

// maxSTLTriangles bounds memory and runtime when parsing untrusted or very dense STL files.
const maxSTLTriangles = 4_000_000

// ErrTooLarge reports an STL file with more triangles than maxSTLTriangles.
var ErrTooLarge = errors.New("too many triangles")

type Shape struct {
	Triangles int
	Volume    float64    // mm^3, absolute value of the signed volume
	Area      float64    // mm^2
	Dims      [3]float64 // sorted extents of the principal-axis box, mm
	Closed    bool       // true when every directed edge is balanced, all vertices are finite, and area > 0
}

func Read(path string) (*Shape, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	tris, err := parse(b)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return measure(tris), nil
}

type tri [3][3]float64

func parse(b []byte) ([]tri, error) {
	return parseWithLimit(b, maxSTLTriangles)
}

func parseWithLimit(b []byte, limit int) ([]tri, error) {
	if len(b) >= 84 {
		n := binary.LittleEndian.Uint32(b[80:84])
		if int64(len(b)) == 84+int64(n)*50 {
			if uint64(n) > uint64(limit) {
				return nil, fmt.Errorf("%w: %d (limit %d)", ErrTooLarge, n, limit)
			}
			out := make([]tri, n)
			for i := range out {
				o := 84 + i*50 + 12
				for v := 0; v < 3; v++ {
					for c := 0; c < 3; c++ {
						val := float64(math.Float32frombits(binary.LittleEndian.Uint32(b[o+(v*3+c)*4:])))
						if math.IsNaN(val) || math.IsInf(val, 0) {
							return nil, fmt.Errorf("non-finite vertex coordinate")
						}
						out[i][v][c] = val
					}
				}
			}
			return out, nil
		}
	}
	if !bytes.HasPrefix(bytes.TrimSpace(b), []byte("solid")) {
		return nil, fmt.Errorf("not an STL file")
	}
	var out []tri
	var cur tri
	k := 0
	sc := bufio.NewScanner(bytes.NewReader(b))
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 4 && f[0] == "vertex" {
			for c := 0; c < 3; c++ {
				v, err := strconv.ParseFloat(f[c+1], 64)
				if err != nil {
					return nil, err
				}
				if math.IsNaN(v) || math.IsInf(v, 0) {
					return nil, fmt.Errorf("non-finite vertex coordinate")
				}
				cur[k%3][c] = v
			}
			k++
			if k%3 == 0 {
				if len(out) >= limit {
					return nil, fmt.Errorf("%w: limit %d", ErrTooLarge, limit)
				}
				out = append(out, cur)
			}
		}
	}
	return out, sc.Err()
}

func mix64(h, x uint64) uint64 {
	h ^= x
	h *= 0x9e3779b97f4a7c15
	h ^= h >> 30
	return h
}

func vertexHash(p [3]float64, seed uint64) uint64 {
	h := seed
	for c := 0; c < 3; c++ {
		v := p[c] + 0 // normalize -0 to +0
		var u uint64
		if math.Abs(v) <= 1e10 {
			u = uint64(int64(math.Round(v * 1e6)))
		} else {
			u = math.Float64bits(v)
		}
		h = mix64(h, u)
	}
	return h
}

func edgeMix(a, b, seed uint64) uint64 {
	x := mix64(seed, a)
	x = mix64(x, b)
	x *= 0xbf58476d1ce4e5b9
	x ^= x >> 27
	x *= 0x94d049bb133111eb
	return x ^ (x >> 31)
}

// isClosed mirrors site/src/approx/diff.ts: every quantized directed edge must be
// balanced by an opposite edge, with two independent 64-bit accumulators to keep memory O(1)
// and collision probability negligible.
func isClosed(ts []tri) bool {
	if len(ts) == 0 {
		return false
	}
	var s1, s2 uint64
	for _, t := range ts {
		for _, p := range t {
			for _, v := range p {
				if math.IsNaN(v) || math.IsInf(v, 0) {
					return false
				}
			}
		}
		h1 := [3]uint64{vertexHash(t[0], 7), vertexHash(t[1], 7), vertexHash(t[2], 7)}
		h2 := [3]uint64{vertexHash(t[0], 11), vertexHash(t[1], 11), vertexHash(t[2], 11)}
		for i := 0; i < 3; i++ {
			j := (i + 1) % 3
			a1, b1 := h1[i], h1[j]
			if a1 < b1 {
				s1 += edgeMix(a1, b1, 13)
			} else if a1 > b1 {
				s1 -= edgeMix(b1, a1, 13)
			}
			a2, b2 := h2[i], h2[j]
			if a2 < b2 {
				s2 += edgeMix(a2, b2, 29)
			} else if a2 > b2 {
				s2 -= edgeMix(b2, a2, 29)
			}
		}
	}
	return s1 == 0 && s2 == 0
}

func sub(a, b [3]float64) [3]float64 { return [3]float64{a[0] - b[0], a[1] - b[1], a[2] - b[2]} }
func cross(a, b [3]float64) [3]float64 {
	return [3]float64{a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]}
}
func dot(a, b [3]float64) float64 { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }

// measure: signed volume and area, and an extent box along the mesh's principal
// axes (area-weighted covariance of the triangle centroids), so a part printed in
// another orientation measures the same.
func measure(ts []tri) *Shape {
	s := &Shape{Triangles: len(ts)}
	var vol float64
	var c [3]float64
	var w float64
	for _, t := range ts {
		vol += dot(t[0], cross(t[1], t[2])) / 6
		a := 0.5 * math.Sqrt(dot(cross(sub(t[1], t[0]), sub(t[2], t[0])), cross(sub(t[1], t[0]), sub(t[2], t[0]))))
		s.Area += a
		for k := 0; k < 3; k++ {
			c[k] += a * (t[0][k] + t[1][k] + t[2][k]) / 3
		}
		w += a
	}
	s.Volume = math.Abs(vol)
	if w == 0 {
		return s
	}
	s.Closed = s.Area > 0 && s.Volume > 0 && isClosed(ts)
	for k := range c {
		c[k] /= w
	}
	var cov [3][3]float64
	for _, t := range ts {
		for _, p := range t {
			d := sub(p, c)
			for i := 0; i < 3; i++ {
				for j := 0; j < 3; j++ {
					cov[i][j] += d[i] * d[j]
				}
			}
		}
	}
	axes := eigenvectors(cov)
	var lo, hi [3]float64
	for i := range lo {
		lo[i], hi[i] = math.Inf(1), math.Inf(-1)
	}
	for _, t := range ts {
		for _, p := range t {
			for i, ax := range axes {
				v := dot(sub(p, c), ax)
				lo[i], hi[i] = math.Min(lo[i], v), math.Max(hi[i], v)
			}
		}
	}
	d := []float64{hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]}
	sort.Float64s(d)
	copy(s.Dims[:], d)
	return s
}

// eigenvectors of a symmetric 3x3 matrix by Jacobi rotations.
func eigenvectors(a [3][3]float64) [3][3]float64 {
	v := [3][3]float64{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}
	for sweep := 0; sweep < 50; sweep++ {
		off := a[0][1]*a[0][1] + a[0][2]*a[0][2] + a[1][2]*a[1][2]
		if off < 1e-18 {
			break
		}
		for p := 0; p < 2; p++ {
			for q := p + 1; q < 3; q++ {
				if math.Abs(a[p][q]) < 1e-30 {
					continue
				}
				theta := (a[q][q] - a[p][p]) / (2 * a[p][q])
				t := math.Copysign(1, theta) / (math.Abs(theta) + math.Sqrt(theta*theta+1))
				cs := 1 / math.Sqrt(t*t+1)
				sn := t * cs
				for k := 0; k < 3; k++ {
					akp, akq := a[k][p], a[k][q]
					a[k][p], a[k][q] = cs*akp-sn*akq, sn*akp+cs*akq
				}
				for k := 0; k < 3; k++ {
					apk, aqk := a[p][k], a[q][k]
					a[p][k], a[q][k] = cs*apk-sn*aqk, sn*apk+cs*aqk
				}
				for k := 0; k < 3; k++ {
					vkp, vkq := v[k][p], v[k][q]
					v[k][p], v[k][q] = cs*vkp-sn*vkq, sn*vkp+cs*vkq
				}
			}
		}
	}
	return [3][3]float64{{v[0][0], v[1][0], v[2][0]}, {v[0][1], v[1][1], v[2][1]}, {v[0][2], v[1][2], v[2][2]}}
}
