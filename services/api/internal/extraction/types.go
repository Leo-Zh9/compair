// Package extraction reads the geometry worker's extraction.json.
package extraction

import (
	"encoding/json"
	"fmt"
	"os"
)

type Props struct {
	Volume           float64        `json:"volume"`
	Area             float64        `json:"area"`
	Centroid         [3]float64     `json:"centroid"`
	PrincipalMoments [3]float64     `json:"principal_moments"`
	PrincipalAxes    [][3]float64   `json:"principal_axes"`
	BBox             [6]float64     `json:"bbox"`
	Dims             [3]float64     `json:"dims"`
	Solids           int            `json:"solids"`
	Faces            int            `json:"faces"`
	UndrawnFaces     int            `json:"undrawn_faces"` // left out of the mesh, so it has a hole there
	Edges            int            `json:"edges"`
	Vertices         int            `json:"vertices"`
	SurfaceTypes     map[string]int `json:"surface_types"`
	D2               []float64      `json:"d2"`
}

type Definition struct {
	Key      string     `json:"key"`
	Name     string     `json:"name"`
	Kind     string     `json:"kind"` // part | assembly
	SourceID string     `json:"source_id"`
	Color    []float64  `json:"color"`
	Geometry string     `json:"geometry"` // B-rep sha256, parts only
	Props    *Props     `json:"props"`
}

type Instance struct {
	Key       string      `json:"key"`
	Parent    string      `json:"parent"`
	Child     string      `json:"child"`
	Name      string      `json:"name"`
	SourceID  string      `json:"source_id"`
	Transform [16]float64 `json:"transform"`
}

type Source struct {
	SHA256      string   `json:"sha256"`
	Bytes       int64    `json:"bytes"`
	LengthUnits []string `json:"declared_length_units"`
}

type Extraction struct {
	Format      string       `json:"format"`
	Algo        string       `json:"algo"`
	Source      Source       `json:"source"`
	Roots       []string     `json:"roots"`
	Definitions []Definition `json:"definitions"`
	Instances   []Instance   `json:"instances"`
	Warnings    []string     `json:"warnings"`
	Damaged     bool         `json:"damaged"` // data is missing that no shape needs, such as a color
}

func Load(path string) (*Extraction, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Parse(b)
}

func Parse(b []byte) (*Extraction, error) {
	var e Extraction
	if err := json.Unmarshal(b, &e); err != nil {
		return nil, err
	}
	if e.Format != "compair.extraction/1" {
		return nil, fmt.Errorf("unsupported extraction format %q", e.Format)
	}
	return &e, nil
}

// Def returns a definition by key.
func (e *Extraction) Def(key string) *Definition {
	for i := range e.Definitions {
		if e.Definitions[i].Key == key {
			return &e.Definitions[i]
		}
	}
	return nil
}
