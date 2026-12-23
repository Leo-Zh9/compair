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
	"strconv"
	"strings"
)

func Read(path string) (*Solid, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	m, err := parse(b)
	if err != nil {
		return nil, err
	}
	if len(m) == 0 {
		return nil, errors.New("no triangles")
	}
	s := New(m)
	if s.Area == 0 {
		return nil, errors.New("no triangle has an area")
	}
	if size := s.Volume + s.Area; math.IsNaN(size) || math.IsInf(size, 0) {
		return nil, errors.New("a corner is not a number")
	}
	return s, nil
}

type tri [3][3]float64

func parse(b []byte) (Mesh, error) {
	if len(b) >= 84 {
		n := binary.LittleEndian.Uint32(b[80:84])
		if int64(len(b)) == 84+int64(n)*50 {
			out := make(Mesh, n)
			for i := range out {
				o := 84 + i*50 + 12
				for v := 0; v < 3; v++ {
					for c := 0; c < 3; c++ {
						out[i][v][c] = float64(math.Float32frombits(binary.LittleEndian.Uint32(b[o+(v*3+c)*4:])))
					}
				}
			}
			return out, nil
		}
	}
	if !bytes.HasPrefix(bytes.TrimSpace(b), []byte("solid")) {
		return nil, fmt.Errorf("not an STL file")
	}
	var out Mesh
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
				cur[k%3][c] = v
			}
			k++
			if k%3 == 0 {
				out = append(out, cur)
			}
		}
	}
	return out, sc.Err()
}

// eigenvectors of a symmetric 3x3 matrix by Jacobi rotations.
func eigenvectors(a [3][3]float64) [3]vec {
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
	return [3]vec{{v[0][0], v[1][0], v[2][0]}, {v[0][1], v[1][1], v[2][1]}, {v[0][2], v[1][2], v[2][2]}}
}
